import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { buildPalette, hexToLinear, linearToOklab, nearestPaletteIndex, oklabDistanceSq, type DitherKind } from '../../pipeline/pixel-dither.js'
import { count, oneOf, uploads } from './shared.js'

/** 一种预设色板：色阶 + 灰阶数。 */
const PALETTES: Readonly<Record<string, { ramps: number[][]; grey: number }>> = {
  gameboy: { ramps: [[0x0f380f, 0x306230, 0x8bac0f, 0x9bbc0f]], grey: 0 },
  pico8: { ramps: [[0x000000, 0x1d2b53, 0x7e2553, 0x008751, 0xab5236, 0x5f574f, 0xc2c3c7, 0xfff1e8]], grey: 0 },
  sepia: { ramps: [[0x2b1d0e, 0x5c3d1e, 0x9c6b30, 0xd9a55c, 0xf5e3c0]], grey: 0 },
  grey: { ramps: [], grey: 8 },
}

/**
 * 把 RGBA 像素量化为调色板 + 有序抖动。
 *
 * 思路：先把每个像素映射到调色板最近色（Oklab 感知距离），
 * 再把「阈值偏移」加在亮度上决定是否上浮一档，从而得到经典像素画质感。
 * @param rgba - 长度 width*height*4 的像素。
 * @param palette - 调色板（0xRRGGBB）。
 * @param kind - 抖动种类。
 * @returns 量化后的 RGBA。
 */
export function quantize(rgba: Uint8Array, palette: readonly number[], kind: DitherKind = 'bayer4'): Uint8Array {
  const out = new Uint8Array(rgba.length)
  const linear = palette.map(hex => linearToOklab(...hexToLinear(hex)))
  for (let index = 0; index < rgba.length; index += 4) {
    const pixel = index / 4
    const x = pixel % 1024
    const y = Math.floor(pixel / 1024)
    const color = ((rgba[index] ?? 0) << 16) | ((rgba[index + 1] ?? 0) << 8) | (rgba[index + 2] ?? 0)
    const nearest = nearestPaletteIndex(color, palette)
    // 抖动的阈值偏移：在最近色与上下文之间做加权的确定性选择。
    const target = linearToOklab(...hexToLinear(color))
    const base = linear[Math.max(0, nearest)] ?? target
    const lift = oklabDistanceSq(target, base) > 0 ? thresholdAt(x, y, kind) - 0.5 : 0
    const better = palette
      .map((hex, candidate) => ({ hex, dist: oklabDistanceSq(target, linear[candidate] ?? target) + lift * Math.abs(candidate - nearest) }))
      .sort((left, right) => left.dist - right.dist)[0]
    const chosen = better?.hex ?? palette[Math.max(0, nearest)] ?? 0
    out[index] = (chosen >> 16) & 255
    out[index + 1] = (chosen >> 8) & 255
    out[index + 2] = chosen & 255
    out[index + 3] = rgba[index + 3] ?? 255
  }
  return out
}

/** 像素阈值：复用 Bayer 4×4，保持确定性。 */
function thresholdAt(x: number, y: number, kind: DitherKind): number {
  if (kind === 'ign') {
    const v = 52.9829189 * ((0.06711056 * x + 0.00583715 * y) % 1)
    return ((v - Math.floor(v)) * 255 + 0.5) / 256
  }
  const bayer4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
  if (kind === 'bayer8') {
    // 由 4×4 递归展开成 8×8。
    const m2 = [0, 2, 3, 1]
    const small = bayer4[(y & 3) * 4 + (x & 3)] ?? 0
    return (4 * small + (m2[(y >> 2) * 2 + (x >> 2)] ?? 0) + 0.5) / 64
  }
  return ((bayer4[(y & 3) * 4 + (x & 3)] ?? 0) + 0.5) / 16
}

/**
 * 像素化：缩小 → 量化 → 最近邻放大回原尺寸，保持硬边。
 *
 * 用 ffmpeg 做缩放与写回（rawvideo 进出），量化在本函数完成。
 * @param input - 像素尺寸、目标像素宽度与量化参数。
 */
async function runPixelate(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const files = uploads(input.images)
  if (files.length === 0) throw new Error('请至少上传一张图片')
  const pixelWidth = count(input.pixels, 96, 8, 512)
  const paletteKey = oneOf(input.palette, Object.keys(PALETTES) as string[], 'grey')
  const kind = oneOf(input.dither, ['bayer4', 'bayer8', 'ign'] as const, 'bayer4') as DitherKind
  const preset = PALETTES[paletteKey] ?? PALETTES.grey ?? { ramps: [], grey: 8 }
  const palette = buildPalette(preset.ramps, preset.grey)
  const outputs = []
  for (const [index, file] of files.entries()) {
    run.progress(index, files.length, `像素化第 ${index + 1}/${files.length} 张`)
    const info = await run.probeStrict(file.relative)
    if (info.width <= 0 || info.height <= 0) throw new Error('无法读取图片尺寸：请换一张常见格式的图片')
    const pixelHeight = Math.max(2, Math.round(pixelWidth * info.height / info.width))
    const raw = await run.asset(`pixel-${Date.now().toString(36)}-${index}.raw`)
    await run.ffmpeg(['-y', '-i', run.absolute(file.relative), '-vf', `scale=${pixelWidth}:${pixelHeight}:flags=area,format=rgba`, '-f', 'rawvideo', raw.path], '缩小到像素网格')
    const bytes = await run.read(raw.relative)
    const quantized = quantize(bytes, palette, kind)
    const quantRaw = await run.save(`pixel-q-${Date.now().toString(36)}-${index}.raw`, Buffer.from(quantized))
    const target = await run.asset(`pixelated-${Date.now().toString(36)}-${index}.png`)
    await run.ffmpeg([
      '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${pixelWidth}x${pixelHeight}`,
      '-i', quantRaw.path,
      '-vf', `scale=${info.width}:${info.height}:flags=neighbor`, target.path,
    ], '放大回原尺寸')
    outputs.push({ image: target, pixel_size: `${pixelWidth}x${pixelHeight}` })
  }
  run.progress(files.length, files.length, '完成')
  return { palette: paletteKey, colors: palette.length, dither: kind, outputs, count: outputs.length }
}

/** 像素化：图片 → 像素风抖动与调色板量化，最近邻放大保持硬边。 */
export const pixelateExecutor: ToolExecutor = {
  fields: [
    { key: 'images', type: 'upload', accept: 'image', multiple: true, maxFiles: 10, label: { zh: '图片', en: 'Images' } },
    { key: 'pixels', type: 'number', defaultValue: 96, min: 8, max: 512, step: 8, label: { zh: '像素宽度', en: 'Pixel width' }, hint: { zh: '越小越像像素画；高度按原比例。', en: 'Smaller is more pixel-art; the height follows the ratio.' } },
    {
      key: 'palette', type: 'select', defaultValue: 'grey', label: { zh: '调色板', en: 'Palette' },
      options: [
        { value: 'grey', label: { zh: '灰阶 8 色', en: 'Grey 8' } },
        { value: 'gameboy', label: { zh: 'Game Boy', en: 'Game Boy' } },
        { value: 'pico8', label: { zh: 'PICO-8', en: 'PICO-8' } },
        { value: 'sepia', label: { zh: '复古棕褐', en: 'Sepia' } },
      ],
    },
    {
      key: 'dither', type: 'select', defaultValue: 'bayer4', label: { zh: '抖动方式', en: 'Dither' },
      options: [
        { value: 'bayer4', label: { zh: 'Bayer 4×4', en: 'Bayer 4x4' } },
        { value: 'bayer8', label: { zh: 'Bayer 8×8', en: 'Bayer 8x8' } },
        { value: 'ign', label: { zh: '交错梯度噪声', en: 'IG noise' } },
      ],
    },
  ],
  run: runPixelate,
}
