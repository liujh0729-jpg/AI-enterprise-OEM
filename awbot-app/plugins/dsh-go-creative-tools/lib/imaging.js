// Dependency-free image handling: read a picture's size from its header, and
// decode / encode 8-bit PNG. This is the fallback path (dev hosts, engines
// without sharp); on the phone the runtime's sharp does the real work. The
// pure pixel ops below serve both, and are what the unit tests exercise.

import { deflateSync, inflateSync } from 'node:zlib'

/** sharp when the host has it (the Android runtime does), else null. */
let sharpLoader
export function loadSharp() {
  sharpLoader ??= import('sharp').then((m) => m.default ?? m).catch(() => null)
  return sharpLoader
}

/**
 * Width and height from PNG / JPEG / GIF / WebP headers.
 * @param {Uint8Array} bytes
 * @returns {{ format: 'png' | 'jpeg' | 'gif' | 'webp', width: number, height: number } | null}
 */
export function imageSize(bytes) {
  const b = bytes
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { format: 'png', width: u32be(b, 16), height: u32be(b, 20) }
  }
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return { format: 'gif', width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8) }
  }
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const chunk = ascii(b, 12, 4)
    if (chunk === 'VP8X') return { format: 'webp', width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) }
    if (chunk === 'VP8 ') return { format: 'webp', width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff }
    if (chunk === 'VP8L') {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)
      return { format: 'webp', width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }
    }
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) { i++; continue }
      const marker = b[i + 1]
      const len = (b[i + 2] << 8) | b[i + 3]
      // SOF0..SOF15 except DHT(D8), JPG(D9), DAC(DA): they carry the size.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { format: 'jpeg', height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] }
      }
      i += 2 + len
    }
  }
  return null
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy?.(out, 8) ?? out.set(data, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/**
 * Encode RGB(A) rows as a PNG.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} pixels RGBA, `width * height * 4` bytes
 */
export function encodePng(width, height, pixels) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter: none
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/**
 * Decode an 8-bit, non-interlaced RGBA/RGB PNG into RGBA pixels. Only what
 * `encodePng` writes and the common 8-bit truecolor forms are handled; any
 * other PNG returns null so the caller can say what is unsupported.
 * @param {Uint8Array} bytes
 * @returns {{ width: number, height: number, rgba: Uint8Array } | null}
 */
export const MAX_PIXELS = 40_000_000
export const MAX_INFLATE = 256 * 1024 * 1024

export function decodePng(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (b.length < 8 || b.readUInt32BE(0) !== 0x89504e47) return null
  let at = 8
  let width = 0
  let height = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  while (at + 12 <= b.length) {
    const len = b.readUInt32BE(at)
    const type = b.toString('ascii', at + 4, at + 8)
    const data = b.subarray(at + 8, at + 8 + len)
    if (type === 'IHDR') {
      if (data.length < 13) return null
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      if (data[8] !== 8) return null
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    at += 12 + len
  }
  if (!width || !height || interlace !== 0 || (colorType !== 6 && colorType !== 2 && colorType !== 0)) return null
  if (width * height > MAX_PIXELS) return null
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1
  let raw
  try { raw = inflateSync(Buffer.concat(idat), { maxOutputLength: MAX_INFLATE }) } catch { return null }
  if (raw.length < (width * channels + 1) * height) return null
  const stride = width * channels
  const out = new Uint8Array(width * height * 4)
  const prev = new Uint8Array(stride)
  const line = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x]
      const a = x >= channels ? line[x - channels] : 0
      const up = prev[x]
      const c = x >= channels ? prev[x - channels] : 0
      let r
      switch (filter) {
        case 0: r = v; break
        case 1: r = v + a; break
        case 2: r = v + up; break
        case 3: r = v + ((a + up) >> 1); break
        case 4: {
          const p = a + up - c
          const pa = Math.abs(p - a); const pb = Math.abs(p - up); const pc = Math.abs(p - c)
          r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)
          break
        }
        default: return null
      }
      line[x] = r & 0xff
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      if (channels === 4) { out[o] = line[x * 4]; out[o + 1] = line[x * 4 + 1]; out[o + 2] = line[x * 4 + 2]; out[o + 3] = line[x * 4 + 3] }
      else if (channels === 3) { out[o] = line[x * 3]; out[o + 1] = line[x * 3 + 1]; out[o + 2] = line[x * 3 + 2]; out[o + 3] = 255 }
      else { out[o] = out[o + 1] = out[o + 2] = line[x]; out[o + 3] = 255 }
    }
    prev.set(line)
  }
  return { width, height, rgba: out }
}

/** Nearest-neighbour scale: exact, and enough for a preview. */
export function scaleNearest(width, height, rgba, toWidth, toHeight) {
  const out = new Uint8Array(toWidth * toHeight * 4)
  for (let y = 0; y < toHeight; y++) {
    const sy = Math.min(height - 1, Math.floor((y * height) / toHeight))
    for (let x = 0; x < toWidth; x++) {
      const sx = Math.min(width - 1, Math.floor((x * width) / toWidth))
      const s = (sy * width + sx) * 4
      const d = (y * toWidth + x) * 4
      out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = rgba[s + 3]
    }
  }
  return out
}

/** Center-crop to the given aspect (width / height), keeping the short side. */
export function cropToAspect(width, height, aspect) {
  const current = width / height
  if (current > aspect) {
    const w = Math.max(1, Math.round(height * aspect))
    return { x: Math.floor((width - w) / 2), y: 0, width: w, height }
  }
  const h = Math.max(1, Math.round(width / aspect))
  return { x: 0, y: Math.floor((height - h) / 2), width, height: h }
}

/** Turn the picture by quarter turns clockwise (`turns` may be negative). */
export function rotate90(width, height, rgba, turns) {
  const t = ((turns % 4) + 4) % 4
  if (t === 0) return { width, height, rgba }
  const swap = t % 2 === 1
  const W = swap ? height : width
  const H = swap ? width : height
  const out = new Uint8Array(W * H * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4
      const [dx, dy] = t === 1 ? [height - 1 - y, x] : t === 2 ? [width - 1 - x, height - 1 - y] : [y, width - 1 - x]
      const d = (dy * W + dx) * 4
      out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = rgba[s + 3]
    }
  }
  return { width: W, height: H, rgba: out }
}

/** Mirror horizontally ('h') or vertically ('v'). */
export function flip(width, height, rgba, dir) {
  const out = new Uint8Array(rgba.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = dir === 'h' ? width - 1 - x : x
      const sy = dir === 'v' ? height - 1 - y : y
      const s = (sy * width + sx) * 4
      const d = (y * width + x) * 4
      out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = rgba[s + 3]
    }
  }
  return out
}

/** Average each `block`×`block` tile over the whole picture. */
export function pixelate(width, height, rgba, block) {
  const out = new Uint8Array(rgba.length)
  for (let by = 0; by < height; by += block) {
    for (let bx = 0; bx < width; bx += block) {
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0
      for (let y = by; y < Math.min(height, by + block); y++) {
        for (let x = bx; x < Math.min(width, bx + block); x++) {
          const i = (y * width + x) * 4
          r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; a += rgba[i + 3]; n++
        }
      }
      r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n); a = Math.round(a / n)
      for (let y = by; y < Math.min(height, by + block); y++) {
        for (let x = bx; x < Math.min(width, bx + block); x++) {
          const i = (y * width + x) * 4
          out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = a
        }
      }
    }
  }
  return out
}

export const COLORS = Object.freeze({ white: [255, 255, 255], black: [0, 0, 0], blue: [64, 128, 255], red: [230, 60, 60], gray: [128, 128, 128] })

/** Pad the picture with a `margin`-wide solid border. */
export function frame(width, height, rgba, margin, color) {
  const [r, g, b] = COLORS[color] ?? COLORS.white
  const W = width + margin * 2
  const H = height + margin * 2
  const out = new Uint8Array(W * H * 4)
  for (let i = 0; i < out.length; i += 4) { out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255 }
  for (let y = 0; y < height; y++) {
    const src = y * width * 4
    const dst = ((y + margin) * W + margin) * 4
    out.set(rgba.subarray(src, src + width * 4), dst)
  }
  return { width: W, height: H, rgba: out }
}

/**
 * Lay decoded pictures into a `columns`-wide grid of square `cell` tiles.
 * @param {{ width: number, height: number, rgba: Uint8Array }[]} images
 */
export function gridCompose(images, { columns = 2, cell = 384, gap = 8, background = 'white' } = {}) {
  const cols = Math.max(1, Math.min(4, Math.round(columns)))
  const rows = Math.ceil(images.length / cols)
  const [br, bg, bb] = COLORS[background] ?? COLORS.white
  const W = cols * cell + (cols + 1) * gap
  const H = rows * cell + (rows + 1) * gap
  const out = new Uint8Array(W * H * 4)
  for (let i = 0; i < out.length; i += 4) { out[i] = br; out[i + 1] = bg; out[i + 2] = bb; out[i + 3] = 255 }
  images.slice(0, cols * rows).forEach((img, idx) => {
    // Cover-crop to square, then nearest-scale to the tile.
    const side = Math.min(img.width, img.height)
    const box = { x: Math.floor((img.width - side) / 2), y: Math.floor((img.height - side) / 2) }
    const square = new Uint8Array(side * side * 4)
    for (let y = 0; y < side; y++) {
      const from = ((box.y + y) * img.width + box.x) * 4
      square.set(img.rgba.subarray(from, from + side * 4), y * side * 4)
    }
    const tile = scaleNearest(side, side, square, cell, cell)
    const cx = gap + (idx % cols) * (cell + gap)
    const cy = gap + Math.floor(idx / cols) * (cell + gap)
    for (let y = 0; y < cell; y++) out.set(tile.subarray(y * cell * 4, (y + 1) * cell * 4), ((cy + y) * W + cx) * 4)
  })
  return { width: W, height: H, rgba: out }
}

/** Stretch each channel's 2%-98% histogram to the full range. */
export function normalize(width, height, rgba) {
  const out = new Uint8Array(rgba.length)
  const total = width * height
  for (let c = 0; c < 3; c++) {
    const hist = new Uint32Array(256)
    for (let i = c; i < rgba.length; i += 4) hist[rgba[i]]++
    const cut = Math.floor(total * 0.02)
    let lo = 0; let acc = 0
    while (lo < 255 && (acc += hist[lo]) < cut) lo++
    let hi = 255; acc = 0
    while (hi > lo && (acc += hist[hi]) < cut) hi--
    const span = Math.max(1, hi - lo)
    for (let i = 0; i < total; i++) {
      const v = rgba[i * 4 + c]
      out[i * 4 + c] = Math.min(255, Math.max(0, Math.round(((v - lo) * 255) / span)))
    }
  }
  for (let i = 3; i < rgba.length; i += 4) out[i] = rgba[i]
  return out
}

/** 3×3 unsharp mask; `amount` around 0.5 reads as "clearer". */
export function sharpen(width, height, rgba, amount = 0.5) {
  const out = new Uint8Array(rgba.length)
  const keep = 1 + 4 * amount
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 4; c++) {
        const i = (y * width + x) * 4 + c
        if (c === 3) { out[i] = rgba[i]; continue }
        const up = y > 0 ? rgba[i - width * 4] : rgba[i]
        const dn = y < height - 1 ? rgba[i + width * 4] : rgba[i]
        const lf = x > 0 ? rgba[i - 4] : rgba[i]
        const rt = x < width - 1 ? rgba[i + 4] : rgba[i]
        out[i] = Math.min(255, Math.max(0, Math.round(rgba[i] * keep - (up + dn + lf + rt) * amount)))
      }
    }
  }
  return out
}

function u32be(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0 }
function u24le(b, i) { return b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) }
function ascii(b, i, n) { return String.fromCharCode(...b.subarray(i, i + n)) }
