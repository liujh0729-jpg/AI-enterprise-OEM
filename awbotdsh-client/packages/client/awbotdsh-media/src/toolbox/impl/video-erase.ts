import type { ToolRun } from '../run.js'

/** 归一化擦除框（0–1）。 */
export interface EraseBox {
  x: number
  y: number
  width: number
  height: number
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

/** 解析并规范化框：支持 `x,y,w,h` 文本或对象；越界值夹回 0–1。 */
export function parseBox(value: unknown): EraseBox | null {
  let raw: { x: number; y: number; width: number; height: number } | null = null
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const x = Number(record.x)
    const y = Number(record.y)
    const width = Number(record.width ?? record.w)
    const height = Number(record.height ?? record.h)
    if ([x, y, width, height].every(Number.isFinite)) raw = { x, y, width, height }
  } else if (typeof value === 'string') {
    const parts = value.split(/[,，\s]+/).map(part => Number(part)).filter(Number.isFinite)
    if (parts.length === 4) raw = { x: parts[0] ?? 0, y: parts[1] ?? 0, width: parts[2] ?? 0, height: parts[3] ?? 0 }
  }
  if (raw === null) return null
  const x = clamp01(raw.x)
  const y = clamp01(raw.y)
  return { x, y, width: Math.min(1 - x, clamp01(raw.width)), height: Math.min(1 - y, clamp01(raw.height)) }
}

/** 像素框：给 delogo 用，最小 2px 且不超出画面。 */
export function pixelBox(box: EraseBox, width: number, height: number): { x: number; y: number; w: number; h: number } {
  const x = Math.max(0, Math.round(box.x * width))
  const y = Math.max(0, Math.round(box.y * height))
  return {
    x,
    y,
    w: Math.max(2, Math.min(width - x, Math.round(box.width * width))),
    h: Math.max(2, Math.min(height - y, Math.round(box.height * height))),
  }
}

/** 把一张图片打成 data URL：逐帧擦除需要把每帧作为图生图输入。 */
export function dataUrlOf(name: string, bytes: Buffer): string {
  const ext = name.toLowerCase().split('.').pop() || ''
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg'
  return `data:${mime};base64,${bytes.toString('base64')}`
}

/**
 * 视频智能擦除：按间隔抽帧 → 逐帧图生图擦除 → 以原帧率为准重铺时间轴 → 合回原音轨。
 * 只处理有叠加层的画面；间隔越小越干净，但调用次数与耗时按比例增加。
 */
export async function eraseVideoFrames(
  run: ToolRun,
  options: { relative: string; name: string; prompt: string; model?: string; intervalSec: number },
): Promise<{ relative: string; url: string; frames: number }> {
  const info = await run.probeStrict(options.relative)
  const total = Math.max(1, Math.floor(info.durationSec / options.intervalSec))
  const frames: string[] = []
  for (let index = 0; index < total; index += 1) {
    run.progress(index, total + 2, `擦除第 ${index + 1}/${total} 帧`)
    const at = index * options.intervalSec
    const frame = await run.asset(`erase-src-${Date.now().toString(36)}-${index}.png`)
    await run.ffmpeg(['-y', '-ss', String(at), '-i', run.absolute(options.relative), '-frames:v', '1', frame.path], `抽帧 ${index + 1}/${total}`)
    const edited = await run.image({
      prompt: options.prompt,
      ...(options.model ? { model: options.model } : {}),
      images: [{ name: `${index}.png`, bytes: await run.read(frame.relative) }],
    })
    const first = edited[0]
    if (first === undefined) throw new Error(`第 ${index + 1} 帧擦除没有返回图片`)
    frames.push(first.path)
  }
  run.progress(total, total + 2, '重铺时间轴')
  const fps = 1 / options.intervalSec
  const listFile = await run.asset(`erase-list-${Date.now().toString(36)}.txt`)
  await run.writeText(listFile.path, frames.map(path => `file '${path.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n')
  const target = await run.asset(`erased-${Date.now().toString(36)}.mp4`)
  await run.ffmpeg([
    '-y',
    '-f', 'concat', '-safe', '0', '-i', listFile.path,
    '-i', run.absolute(options.relative),
    '-map', '0:v:0', '-map', '1:a?',
    '-r', String(fps),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'copy', '-shortest',
    target.path,
  ], '合成擦除视频')
  run.progress(total + 2, total + 2, '完成')
  return { relative: target.relative, url: target.url, frames: frames.length }
}
