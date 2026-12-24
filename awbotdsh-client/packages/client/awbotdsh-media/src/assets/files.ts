import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { IncomingMessage } from 'node:http'

const EXT_ALLOW = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.mov', '.webm', '.mp3', '.wav', '.m4a', '.opus', '.ogg', '.srt', '.txt', '.md', '.json'])

export interface SavedUpload {
  name: string
  relative: string
  path: string
  bytes: number
}

/** 上传上限的展示文本：≥1GB 用 GB，其余用 MB（1024MB 显示为 1GB）。 */
export function formatUploadLimit(maxBytes: number): string {
  if (maxBytes >= 1024 * 1024 * 1024) return `${Number((maxBytes / 1024 / 1024 / 1024).toFixed(2))}GB`
  return `${Math.round(maxBytes / 1024 / 1024)}MB`
}

export function safeUploadName(raw: string): { name: string; ext: string } {
  const base = (raw || 'upload').replace(/[\\/]+/g, '-').replace(/[<>:"|?*\u0000-\u001f]/g, '-').trim().slice(0, 120) || 'upload'
  const ext = extname(base).toLowerCase()
  if (!EXT_ALLOW.has(ext)) return { name: base + '.bin', ext: '.bin' }
  return { name: base, ext }
}

/**
 * 把请求体写成文件。请求中断、超出大小上限、磁盘写入失败都会删掉半成品：
 * 上传要么得到完整文件与台账条目，要么什么都不留下。
 */
export async function saveUploadStream(
  req: IncomingMessage,
  dir: string,
  relativeDir: string,
  rawName: string,
  maxBytes: number,
): Promise<SavedUpload> {
  const { name, ext } = safeUploadName(rawName)
  const stored = `${randomUUID()}${ext}`
  await mkdir(dir, { recursive: true })
  const target = join(dir, stored)
  let bytes = 0
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.byteLength
      if (bytes > maxBytes) {
        done(new Error(`上传文件超过 ${formatUploadLimit(maxBytes)}`))
        return
      }
      done(null, chunk)
    },
  })
  try {
    // pipeline 负责传播请求错误/中断与写入错误，并销毁两端流。
    await pipeline(req, limit, createWriteStream(target))
    if (bytes === 0) throw new Error('上传文件为空')
  } catch (error) {
    await unlink(target).catch(() => undefined)
    throw error
  }
  return { name, relative: `${relativeDir}/${stored}`.replace(/\/+/g, '/'), path: target, bytes }
}
