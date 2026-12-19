/**
 * 图片嵌入 PDF：JPEG 原样嵌入（DCTDecode），PNG 解码成 RGB 像素后以 Flate 压缩嵌入。
 * 只做本地、无第三方解码器的格式；其他格式给出可行动的错误。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/pdf/images
 */
import { deflateSync, inflateSync } from 'node:zlib'

/** 解码后的图片：宽高与可直接嵌入的原始像素 / JPEG 数据。 */
export interface EmbeddedImage {
  width: number
  height: number
  /** jpeg 数据原样嵌入；rgb 为已展平的 RGB 像素。 */
  kind: 'jpeg' | 'rgb'
  data: Buffer
}

/** 从 JPEG 的 SOF 段读宽高。 */
export function jpegSize (jpeg: Buffer): { width: number; height: number } {
  let offset = 2
  while (offset + 9 < jpeg.length) {
    if (jpeg[offset] !== 0xFF) { offset += 1; continue }
    const marker = jpeg[offset + 1]
    const length = jpeg.readUInt16BE(offset + 2)
    if (marker !== undefined && marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      return { height: jpeg.readUInt16BE(offset + 5), width: jpeg.readUInt16BE(offset + 7) }
    }
    offset += 2 + length
  }
  throw new Error('无法读取 JPEG 尺寸：文件可能已损坏')
}

function paeth (a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/**
 * 解码 PNG（8 位，颜色类型 0/2/3/4/6，支持调色板与 tRNS），返回不透明底上的 RGB 像素。
 * @param png - 完整 PNG 字节。
 * @param background - 透明通道合成用的底色（0–255 的 RGB）。
 */
export function decodePng (png: Buffer, background: [number, number, number] = [255, 255, 255]): { width: number; height: number; rgb: Buffer } {
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504E47) throw new Error('不是有效的 PNG 图片')
  let offset = 8
  let width = 0
  let height = 0
  let depth = 8
  let colorType = 0
  let palette: Buffer | null = null
  let alpha: Buffer | null = null
  const idat: Buffer[] = []
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    const body = png.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      depth = body[8] ?? 8
      colorType = body[9] ?? 0
      if (body[12] !== 0) throw new Error('不支持隔行扫描的 PNG；请另存为非隔行 PNG')
    } else if (type === 'PLTE') palette = Buffer.from(body)
    else if (type === 'tRNS') alpha = Buffer.from(body)
    else if (type === 'IDAT') idat.push(Buffer.from(body))
    else if (type === 'IEND') break
  }
  if (!width || !height) throw new Error('PNG 缺少 IHDR：文件可能已损坏')
  // 伪造的头部可以声称巨大尺寸：先按像素总量设上限，再开始分配内存。
  const MAX_PIXELS = 80_000_000
  if (width * height > MAX_PIXELS) throw new Error(`图片过大：${width}×${height}，超过 ${MAX_PIXELS / 1_000_000} 百万像素上限`)
  if (depth !== 8) throw new Error(`暂不支持 ${depth} 位的 PNG；请另存为 8 位 PNG`)
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0
  if (!channels) throw new Error(`不支持的 PNG 颜色类型：${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  if (raw.length < height * (stride + 1)) throw new Error('PNG 像素数据不完整：文件可能已损坏')
  const pixels = Buffer.alloc(height * stride)
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)] ?? 0
    const input = raw.subarray(row * (stride + 1) + 1, row * (stride + 1) + 1 + stride)
    const out = pixels.subarray(row * stride, (row + 1) * stride)
    const prev = row ? pixels.subarray((row - 1) * stride, row * stride) : null
    for (let index = 0; index < stride; index += 1) {
      const left = index >= channels ? (out[index - channels] ?? 0) : 0
      const up = prev ? prev[index] ?? 0 : 0
      const upLeft = prev && index >= channels ? prev[index - channels] ?? 0 : 0
      const value = input[index] ?? 0
      out[index] = filter === 0 ? value
        : filter === 1 ? (value + left) & 0xFF
          : filter === 2 ? (value + up) & 0xFF
            : filter === 3 ? (value + Math.floor((left + up) / 2)) & 0xFF
              : (value + paeth(left, up, upLeft)) & 0xFF
    }
  }
  const rgb = Buffer.alloc(width * height * 3)
  for (let index = 0; index < width * height; index += 1) {
    const [red, green, blue, alphaValue] = pixelOf(pixels, index, channels, colorType, palette, alpha)
    const mix = (channel: number, base: number): number => Math.round((channel * alphaValue + base * (255 - alphaValue)) / 255)
    rgb[index * 3] = mix(red, background[0])
    rgb[index * 3 + 1] = mix(green, background[1])
    rgb[index * 3 + 2] = mix(blue, background[2])
  }
  return { width, height, rgb }
}

function pixelOf (pixels: Buffer, index: number, channels: number, colorType: number, palette: Buffer | null, alpha: Buffer | null): [number, number, number, number] {
  const at = index * channels
  if (colorType === 0) {
    const value = pixels[at] ?? 0
    return [value, value, value, 255]
  }
  if (colorType === 4) {
    const value = pixels[at] ?? 0
    return [value, value, value, pixels[at + 1] ?? 255]
  }
  if (colorType === 3) {
    const entry = pixels[at] ?? 0
    return [palette?.[entry * 3] ?? 0, palette?.[entry * 3 + 1] ?? 0, palette?.[entry * 3 + 2] ?? 0, alpha?.[entry] ?? 255]
  }
  if (colorType === 2) return [pixels[at] ?? 0, pixels[at + 1] ?? 0, pixels[at + 2] ?? 0, 255]
  return [pixels[at] ?? 0, pixels[at + 1] ?? 0, pixels[at + 2] ?? 0, pixels[at + 3] ?? 255]
}

/** 把图片字节解码成可嵌入的形式：JPEG 原样，PNG 解码为 RGB。 */
export function decodeImage (bytes: Uint8Array): EmbeddedImage {
  const buffer = Buffer.from(bytes)
  if (buffer[0] === 0xFF && buffer[1] === 0xD8) {
    const size = jpegSize(buffer)
    return { width: size.width, height: size.height, kind: 'jpeg', data: buffer }
  }
  if (buffer.length >= 8 && buffer.readUInt32BE(0) === 0x89504E47) {
    const png = decodePng(buffer)
    return { width: png.width, height: png.height, kind: 'rgb', data: png.rgb }
  }
  throw new Error('只支持 JPEG 与 PNG 图片；其他格式请先转换')
}

export { deflateSync }
