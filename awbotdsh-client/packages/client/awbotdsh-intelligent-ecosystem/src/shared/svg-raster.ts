/**
 * SVG 栅格化：导图与原型共用一套 sharp 加载与缩放逻辑，错误文案由调用方注入。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/shared/svg-raster
 */
import { createRequire } from 'node:module'

export interface SvgRasterOptions {
  format: 'png' | 'jpeg'
  scale: number
  background?: string
}

export interface SvgRasterProfile {
  /** sharp 的 density 基数：导图 96，原型 72。 */
  density: number
  /** 缺少 sharp 时抛出的域内错误。 */
  unavailable: () => Error
}

interface SharpChain {
  flatten(options: { background: string }): SharpChain
  png(): SharpChain
  jpeg(options: { quality: number }): SharpChain
  toBuffer(): Promise<Buffer>
}

type SharpFactory = (input: Buffer, options?: Record<string, unknown>) => SharpChain

const require = createRequire(import.meta.url)
let cached: SharpFactory | null | undefined

function loadSharp (): SharpFactory | null {
  if (cached !== undefined) return cached
  try {
    cached = require('sharp') as SharpFactory
  } catch {
    cached = null
  }
  return cached
}

export function rasterAvailable (): boolean {
  return loadSharp() !== null
}

export async function rasterizeSvg (
  svg: string,
  options: SvgRasterOptions,
  profile: SvgRasterProfile,
): Promise<Uint8Array> {
  const sharp = loadSharp()
  if (!sharp) throw profile.unavailable()
  const scale = Math.min(4, Math.max(1, options.scale))
  let pipeline = sharp(Buffer.from(svg), { density: Math.round(profile.density * scale) })
  if (options.background) pipeline = pipeline.flatten({ background: options.background })
  pipeline = options.format === 'png' ? pipeline.png() : pipeline.jpeg({ quality: 90 })
  return new Uint8Array(await pipeline.toBuffer())
}
