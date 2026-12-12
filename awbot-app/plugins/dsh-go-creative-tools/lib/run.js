// The real work: turn the picked bytes plus form values into an output file.
//
// Two engines behind one surface:
//   sharp (present in the phone runtime) decodes JPEG/PNG/WebP, does the
//   transform, encodes the result, and renders the preview.
//   Without sharp (dev hosts, older engines) the same tools run through the
//   pure-JS PNG path in imaging.js — PNG in, PNG out, honest error otherwise.
//
// Outputs are written to the engine's workspace (`~/workspace/creative-out`,
// override with DSH_GO_CREATIVE_OUT) so the app's file browser and `@` picks
// can see them; the result card carries the saved path.

import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  COLORS, cropToAspect, decodePng, encodePng, flip, frame as framePad,
  gridCompose, imageSize, loadSharp, normalize, pixelate, rotate90, scaleNearest, sharpen,
} from './imaging.js'

/** The image component's data-URL budget (64 KiB), in characters. */
const MAX_IMAGE_CHARS = 64 * 1024
/** Never feed the pixel pipeline more than this (40 MP matches decodePng). */
const LIMIT_PIXELS = 40_000_000
/** Cap output sides so a tap on a huge picture can't melt the phone. */
const MAX_SIDE = 8192

const lang = (locale) => (typeof locale === 'string' && locale.toLowerCase().startsWith('en') ? 'en' : 'zh')
export const say = (locale, zh, en) => (lang(locale) === 'en' ? en : zh)

export function defaultOutDir() {
  return process.env.DSH_GO_CREATIVE_OUT || join(homedir(), 'workspace', 'creative-out')
}

/**
 * Run a local tool over the picked files.
 * @param {{ id: string }} tool catalog entry with `uses: 'local'`
 * @param {{ name?: string, bytes: Uint8Array }[]} files in pick order
 * @param {Record<string, unknown>} data form values
 * @param {string} [locale]
 * @param {string} [outDir]
 * @returns {Promise<{ kind: 'file' | 'error' | 'info', message: string, preview?: object | null, facts?: [string, string][], saved?: string }>}
 */
export async function runTool(tool, files, data = {}, locale = 'zh', outDir = defaultOutDir()) {
  const first = files?.[0]
  if (!first?.bytes) return { kind: 'info', message: say(locale, '先选择一张图片。', 'Pick a picture first.') }
  const en = lang(locale) === 'en'
  const sharp = await loadSharp()
  let out
  try {
    out = sharp ? await runSharp(sharp, tool.id, files, data, en) : await runFallback(tool.id, files, data, en)
  } catch (error) {
    return { kind: 'error', message: say(locale, `处理失败：${error?.message ?? error}`, `Processing failed: ${error?.message ?? error}`) }
  }
  if (out.kind !== 'ok') return { kind: 'error', message: out.message }
  const name = `${tool.id}-${stamp()}-${randomBytes(3).toString('hex')}.${out.ext}`
  const saved = join(outDir, name)
  try {
    await mkdir(outDir, { recursive: true })
    await writeFile(saved, out.buffer)
  } catch (error) {
    return { kind: 'error', message: say(locale, `保存失败：${error?.message ?? error}`, `Saving failed: ${error?.message ?? error}`) }
  }
  const preview = sharp ? await previewSharp(sharp, out.buffer) : previewPng(out.buffer)
  const facts = [
    [say(locale, '输入', 'Input'), out.from],
    [say(locale, '输出', 'Output'), out.width && out.height ? `${out.width}×${out.height}` : '?'],
    [say(locale, '大小', 'Size'), kb(out.buffer.length)],
    [say(locale, '已保存到', 'Saved to'), saved],
  ]
  return { kind: 'file', message: out.note ?? (en ? 'done' : '已完成'), preview: preview ?? null, facts, saved }
}

const stamp = () => new Date().toISOString().slice(2, 10).replace(/-/g, '') + '-' + new Date().toTimeString().slice(0, 8).replace(/:/g, '')
const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

function parseAspect(text) {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(text ?? ''))
  return m ? Number(m[1]) / Number(m[2]) : null
}

function num(value, fallback, min, max) {
  if (value === '' || value === null || value === undefined) return fallback
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** Output format follows the input unless asked otherwise; GIF and friends go PNG-safe. */
function matchFormat(format) {
  return format === 'jpeg' || format === 'jpg' || format === 'webp' ? (format === 'jpg' ? 'jpeg' : format) : 'png'
}

function encode(pipeline, format, quality) {
  if (format === 'jpeg') return pipeline.jpeg({ quality: quality ?? 85, mozjpeg: true })
  if (format === 'webp') return pipeline.webp({ quality: quality ?? 80 })
  return pipeline.png()
}

/** EXIF-orient-aware display size: metadata orientation 5-8 carry a 90° turn. */
function metaSize(meta) {
  const swapped = meta.orientation !== undefined && meta.orientation >= 5 && meta.orientation <= 8
  return { width: swapped ? meta.height : meta.width, height: swapped ? meta.width : meta.height }
}

/** sharp wants {r,g,b,alpha} objects, not the catalog's plain arrays. */
function bg(color, alpha = 1) {
  const v = COLORS[String(color)] ?? COLORS.white
  return { r: v[0], g: v[1], b: v[2], alpha }
}

// ── sharp path ─────────────────────────────────────────────────────────────

async function runSharp(sharp, id, files, data, en) {
  if (id === 'collage') return collageSharp(sharp, files, data, en)
  const bytes = files[0].bytes
  const meta = await sharp(bytes, { limitInputPixels: LIMIT_PIXELS, failOn: 'warning' }).metadata()
  const size = metaSize(meta)
  const from = size.width && size.height ? `${size.width}×${size.height}` : '?'
  const outFormat = matchFormat(meta.format)
  const quality = num(data.quality, 85, 10, 100)
  let pipeline = sharp(bytes, { limitInputPixels: LIMIT_PIXELS, failOn: 'warning' }).rotate()

  switch (id) {
    case 'crop': {
      const turns = Math.round(num(data.rotate, 0, 0, 270) / 90) % 4
      if (turns) {
        // Bake EXIF first: sharp applies one rotate() per pipeline.
        const normalized = await pipeline.toBuffer()
        pipeline = sharp(normalized).rotate(turns * 90)
        if (turns % 2) [size.width, size.height] = [size.height, size.width]
      }
      const aspect = parseAspect(data.aspect)
      if (aspect && size.width && size.height) {
        const box = cropToAspect(size.width, size.height, aspect)
        pipeline = pipeline.extract({ left: box.x, top: box.y, width: box.width, height: box.height })
      }
      break
    }
    case 'rotate': {
      // Bake EXIF orientation first, then apply the requested turn on top.
      const normalized = await pipeline.toBuffer()
      pipeline = sharp(normalized).rotate(num(data.rotate, 0, 0, 270))
      if (data.flip === 'h') pipeline = pipeline.flop()
      else if (data.flip === 'v') pipeline = pipeline.flip()
      break
    }
    case 'resize': {
      const w = num(data.width, 0, 0, MAX_SIDE)
      const h = num(data.height, 0, 0, MAX_SIDE)
      // A fresh pipeline per encode() call: sharp instances are mutable.
      const shaped = () => {
        const p = sharp(bytes, { limitInputPixels: LIMIT_PIXELS, failOn: 'warning' }).rotate()
        return w || h ? p.resize({ width: w || undefined, height: h || undefined, fit: 'inside' }) : p
      }
      const maxKB = num(data.maxKB, 0, 0, 5120)
      let format = outFormat
      if (maxKB && format === 'png') format = 'jpeg' // PNG has no quality dial
      let q = quality
      let buffer = await encode(shaped(), format, q).toBuffer()
      for (let i = 0; maxKB && i < 5 && buffer.length > maxKB * 1024 && q > 12; i++) {
        q = Math.max(12, q - 14)
        buffer = await encode(shaped(), format, q).toBuffer()
      }
      for (let i = 0; maxKB && i < 4 && buffer.length > maxKB * 1024; i++) {
        const div = 1 << (i + 1)
        const mw = Math.max(64, Math.round((size.width || 1024) / div))
        const mh = Math.max(64, Math.round((size.height || 1024) / div))
        buffer = await encode(sharp(bytes, { limitInputPixels: LIMIT_PIXELS, failOn: 'warning' }).rotate().resize(mw, mh), format, Math.min(q, 70)).toBuffer()
      }
      if (maxKB && buffer.length > maxKB * 1024) {
        return { kind: 'error', message: en ? `Could not reach ${maxKB} KB; the smallest pass is ${kb(buffer.length)}.` : `压不到 ${maxKB} KB，最小约 ${kb(buffer.length)}。` }
      }
      return await done(sharp, buffer, format, from, maxKB ? (en ? `compressed to ${kb(buffer.length)}` : `已压到 ${kb(buffer.length)}`) : null)
    }
    case 'convert': {
      const target = ['jpeg', 'png', 'webp'].includes(String(data.format)) ? String(data.format) : 'jpeg'
      const buffer = await encode(pipeline, target, quality).toBuffer()
      return await done(sharp, buffer, target, from, null)
    }
    case 'filter': {
      const style = String(data.style ?? 'natural')
      if (style === 'fresh') pipeline = pipeline.modulate({ saturation: 1.12, brightness: 1.03 })
      else if (style === 'film') pipeline = pipeline.gamma(1.06).modulate({ saturation: 0.92 })
      else if (style === 'mono') pipeline = pipeline.grayscale()
      else if (style === 'vintage') pipeline = pipeline.gamma(1.08).modulate({ saturation: 0.78, brightness: 0.96 }).tint({ r: 255, g: 232, b: 204 })
      else if (style === 'warm') pipeline = pipeline.modulate({ saturation: 1.06, brightness: 1.02, hue: 6 })
      const buffer = await encode(pipeline, outFormat, quality).toBuffer()
      return await done(sharp, buffer, outFormat, from, null)
    }
    case 'mosaic': {
      const block = num(data.block, 12, 2, 64)
      if (!size.width || !size.height) return { kind: 'error', message: en ? 'Could not read the picture size.' : '读不出图片尺寸。' }
      const buffer = await encode(
        pipeline.resize(Math.max(1, Math.floor(size.width / block)), Math.max(1, Math.floor(size.height / block)), { kernel: 'nearest' })
          .resize(size.width, size.height, { kernel: 'nearest' }),
        outFormat, quality,
      ).toBuffer()
      return await done(sharp, buffer, outFormat, from, null)
    }
    case 'frame': {
      const margin = num(data.margin, 24, 0, 120)
      const buffer = await encode(
        pipeline.extend({ top: margin, bottom: margin, left: margin, right: margin, background: bg(data.color ?? 'white') }),
        outFormat, quality,
      ).toBuffer()
      return await done(sharp, buffer, outFormat, from, null)
    }
    case 'enhance': {
      const buffer = await encode(pipeline.normalize().sharpen(0.6).modulate({ saturation: 1.06 }), outFormat, quality).toBuffer()
      return await done(sharp, buffer, outFormat, from, null)
    }
    case 'superres': {
      if (!size.width || !size.height) return { kind: 'error', message: en ? 'Could not read the picture size.' : '读不出图片尺寸。' }
      const cap = Math.max(1, Math.min(2, MAX_SIDE / Math.max(size.width, size.height)))
      const buffer = await encode(
        pipeline.resize(Math.round(size.width * cap), Math.round(size.height * cap), { kernel: 'lanczos3' }).sharpen(0.8),
        outFormat, quality,
      ).toBuffer()
      return await done(sharp, buffer, outFormat, from, null)
    }
    default:
      return { kind: 'error', message: en ? `Tool ${id} has no local implementation.` : `工具 ${id} 没有本机实现。` }
  }
  const buffer = await encode(pipeline, outFormat, quality).toBuffer()
  return await done(sharp, buffer, outFormat, from, null)
}

async function collageSharp(sharp, files, data, en) {
  const picks = files.slice(0, 4)
  if (picks.length < 2) return { kind: 'error', message: en ? 'Collage needs at least two pictures.' : '拼图至少选两张图。' }
  const cell = 640
  const gap = 8
  const cols = num(data.columns, 2, 1, 4)
  const rows = Math.ceil(picks.length / cols)
  const W = cols * cell + (cols + 1) * gap
  const H = rows * cell + (rows + 1) * gap
  const tiles = []
  for (let i = 0; i < picks.length; i++) {
    const buf = await sharp(picks[i].bytes, { limitInputPixels: LIMIT_PIXELS, failOn: 'warning' })
      .rotate().resize(cell, cell, { fit: 'cover' }).png().toBuffer()
    tiles.push({ input: buf, left: gap + (i % cols) * (cell + gap), top: gap + Math.floor(i / cols) * (cell + gap) })
  }
  const meta = await sharp(picks[0].bytes, { failOn: 'warning' }).metadata()
  const format = matchFormat(meta.format)
  const buffer = await encode(
    sharp({ create: { width: W, height: H, channels: 4, background: bg(data.color ?? 'white') } }).composite(tiles),
    format, 85,
  ).toBuffer()
  return await done(sharp, buffer, format, sayFrom(en, picks.length), null)
}
const sayFrom = (en, n) => (en ? `${n} pictures` : `${n} 张图`)

async function done(sharp, buffer, ext, from, note) {
  const info = await sharp(buffer, { failOn: 'warning' }).metadata()
  return { kind: 'ok', buffer, ext, from, width: info.width, height: info.height, note: note ?? undefined }
}

// ── pure-JS fallback (no sharp on this host) ───────────────────────────────

const STYLES = {
  natural: (r, g, b) => [r, g, b],
  fresh: (r, g, b) => [r * 0.9 + 10, g * 1.02 + 6, b * 1.03 + 4],
  film: (r, g, b) => [r * 1.05 + 8, g * 0.98 + 4, b * 0.94 + 10],
  mono: (r, g, b) => { const y = 0.299 * r + 0.587 * g + 0.114 * b; return [y, y, y] },
  vintage: (r, g, b) => [r * 0.9 + 20, g * 0.85 + 12, b * 0.7 + 6],
  warm: (r, g, b) => [r * 1.06 + 6, g * 1.0 + 2, b * 0.92],
}

function applyStyle(rgba, style) {
  const fn = STYLES[style] ?? STYLES.natural
  const out = new Uint8Array(rgba.length)
  for (let i = 0; i < rgba.length; i += 4) {
    const [r, g, b] = fn(rgba[i], rgba[i + 1], rgba[i + 2])
    out[i] = Math.min(255, Math.max(0, Math.round(r)))
    out[i + 1] = Math.min(255, Math.max(0, Math.round(g)))
    out[i + 2] = Math.min(255, Math.max(0, Math.round(b)))
    out[i + 3] = rgba[i + 3]
  }
  return out
}

/** PNG-only pipeline for hosts without sharp; same tools, same result shape. */
async function runFallback(id, files, data, en) {
  const decode = (f) => decodePng(f.bytes)
  const notPng = { kind: 'error', message: en
    ? 'This build has no decoder for that format; pick a PNG (the phone build reads JPEG/WebP too).'
    : '当前环境只能解码 PNG，请选 PNG 图片（手机端可解 JPEG/WebP）。' }

  if (id === 'collage') {
    const imgs = []
    for (const f of files.slice(0, 4)) {
      const img = decode(f)
      if (!img) return notPng
      imgs.push(img)
    }
    if (imgs.length < 2) return { kind: 'error', message: en ? 'Collage needs at least two pictures.' : '拼图至少选两张图。' }
    const grid = gridCompose(imgs, { columns: num(data.columns, 2, 1, 4), cell: 384, gap: 8, background: String(data.color ?? 'white') })
    return { kind: 'ok', buffer: encodePng(grid.width, grid.height, grid.rgba), ext: 'png', width: grid.width, height: grid.height, from: sayFrom(en, imgs.length) }
  }

  const png = decode(files[0])
  if (!png) return notPng
  let { width, height, rgba } = png
  const from = `${width}×${height}`
  switch (id) {
    case 'crop': {
      const turns = Math.round(num(data.rotate, 0, 0, 270) / 90) % 4
      if (turns) ({ width, height, rgba } = rotate90(width, height, rgba, turns))
      const aspect = parseAspect(data.aspect)
      if (aspect) {
        const box = cropToAspect(width, height, aspect)
        const next = new Uint8Array(box.width * box.height * 4)
        for (let y = 0; y < box.height; y++) {
          const row = ((box.y + y) * width + box.x) * 4
          next.set(rgba.subarray(row, row + box.width * 4), y * box.width * 4)
        }
        width = box.width; height = box.height; rgba = next
      }
      break
    }
    case 'rotate': {
      const turns = Math.round(num(data.rotate, 0, 0, 270) / 90) % 4
      if (turns) ({ width, height, rgba } = rotate90(width, height, rgba, turns))
      if (data.flip === 'h' || data.flip === 'v') rgba = flip(width, height, rgba, data.flip)
      break
    }
    case 'resize': {
      const w = num(data.width, width, 16, MAX_SIDE)
      const h = num(data.height, height, 16, MAX_SIDE)
      if (w !== width || h !== height) {
        rgba = scaleNearest(width, height, rgba, w, h)
        width = w; height = h
      }
      if (num(data.maxKB, 0, 0, 5120)) {
        return { kind: 'error', message: en ? 'Byte-size compression needs the phone build (sharp); this host only rescales.' : '限体积压缩需要手机端环境；此环境只能改尺寸。' }
      }
      break
    }
    case 'convert': {
      if (data.format && String(data.format) !== 'png') {
        return { kind: 'error', message: en ? 'This build can only write PNG; the phone build also writes JPEG/WebP.' : '此环境只能输出 PNG；手机端可输出 JPEG/WebP。' }
      }
      break
    }
    case 'filter':
      rgba = applyStyle(rgba, String(data.style ?? 'natural'))
      break
    case 'mosaic':
      rgba = pixelate(width, height, rgba, num(data.block, 12, 2, 64))
      break
    case 'frame': {
      const margin = num(data.margin, 24, 0, 120)
      ;({ width, height, rgba } = framePad(width, height, rgba, margin, String(data.color ?? 'white')))
      break
    }
    case 'enhance':
      rgba = sharpen(width, height, normalize(width, height, rgba), 0.5)
      break
    case 'superres': {
      const cap = Math.max(1, Math.min(2, MAX_SIDE / Math.max(width, height)))
      const src = rgba
      const sw = width; const sh = height
      width = Math.round(width * cap); height = Math.round(height * cap)
      rgba = scaleNearest(sw, sh, src, width, height)
      break
    }
    default:
      return { kind: 'error', message: en ? `Tool ${id} has no local implementation.` : `工具 ${id} 没有本机实现。` }
  }
  return { kind: 'ok', buffer: encodePng(width, height, rgba), ext: 'png', width, height, from }
}

// ── preview (data-URL budget) ──────────────────────────────────────────────

async function previewSharp(sharp, buffer) {
  for (const side of [512, 384, 288, 208]) {
    for (const q of [72, 60, 48]) {
      const small = await sharp(buffer, { failOn: 'warning' })
        .resize(side, side, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: q })
        .toBuffer({ resolveWithObject: true })
      const src = `data:image/jpeg;base64,${small.data.toString('base64')}`
      if (src.length <= MAX_IMAGE_CHARS) {
        return { src, aspect: small.info.width / small.info.height, alt: `${small.info.width}×${small.info.height}`, caption: `${small.info.width}×${small.info.height}` }
      }
    }
  }
  return null
}

function previewPng(pngBuffer) {
  const wrap = (buf) => {
    const size = imageSize(buf)
    if (!size) return null
    const src = `data:image/png;base64,${Buffer.from(buf).toString('base64')}`
    if (src.length > MAX_IMAGE_CHARS) return null
    return { src, aspect: size.width / size.height, alt: `${size.width}×${size.height}`, caption: `${size.width}×${size.height}` }
  }
  const direct = wrap(pngBuffer)
  if (direct) return direct
  // Halve until it fits the component's budget, or drop the picture.
  let img = decodePng(pngBuffer)
  for (let i = 0; i < 3 && img; i++) {
    const w = Math.max(1, img.width >> 1)
    const h = Math.max(1, img.height >> 1)
    img = decodePng(encodePng(w, h, scaleNearest(img.width, img.height, img.rgba, w, h)))
    const hit = img && wrap(encodePng(img.width, img.height, img.rgba))
    if (hit) return hit
  }
  return null
}
