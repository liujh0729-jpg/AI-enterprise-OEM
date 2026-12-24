import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resumableDownload } from '../../src/local-compute/runtime/resumable-download.js'

/**
 * 用替身 fetch 覆盖续传、服务器不支持 Range、416 已完成与不完整检测，
 * 不依赖网络。
 */
let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'lc-resume-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const body = (text: string): ReadableStream<Uint8Array> => new ReadableStream({
  start(controller) {
    controller.enqueue(new TextEncoder().encode(text))
    controller.close()
  },
})

describe('断点续传下载（移植自参考实现）', () => {
  it('首次下载写入 target', async () => {
    const partial = join(dir, 'm.bin.part')
    const target = join(dir, 'm.bin')
    await resumableDownload({
      url: 'http://127.0.0.1/f', partial, target, expectedSize: 5,
      fetch: async () => new Response(body('hello'), { status: 200 }),
    })
    expect(await readFile(target, 'utf8')).toBe('hello')
  })

  it('已有部分文件时发 Range 并追加（206）', async () => {
    const partial = join(dir, 'm.bin.part')
    const target = join(dir, 'm.bin')
    await writeFile(partial, 'hel')
    let rangeHeader = ''
    await resumableDownload({
      url: 'http://127.0.0.1/f', partial, target, expectedSize: 5,
      fetch: async (_url, init) => {
        rangeHeader = String(new Headers(init?.headers).get('range'))
        return new Response(body('lo'), { status: 206 })
      },
    })
    expect(rangeHeader).toBe('bytes=3-')
    expect(await readFile(target, 'utf8')).toBe('hello')
  })

  it('服务器不支持 Range（200）时从头写', async () => {
    const partial = join(dir, 'm.bin.part')
    const target = join(dir, 'm.bin')
    await writeFile(partial, 'old')
    await resumableDownload({
      url: 'http://127.0.0.1/f', partial, target,
      fetch: async () => new Response(body('fresh'), { status: 200 }),
    })
    expect(await readFile(target, 'utf8')).toBe('fresh')
  })

  it('416 且本地已完整时视为成功', async () => {
    const partial = join(dir, 'm.bin.part')
    const target = join(dir, 'm.bin')
    await writeFile(partial, 'hello')
    await resumableDownload({
      url: 'http://127.0.0.1/f', partial, target, expectedSize: 5,
      fetch: async () => new Response(null, { status: 416 }),
    })
    expect(await readFile(target, 'utf8')).toBe('hello')
  })

  it('内容不完整时报错并重试', async () => {
    const partial = join(dir, 'm.bin.part')
    const target = join(dir, 'm.bin')
    let calls = 0
    await expect(resumableDownload({
      url: 'http://127.0.0.1/f', partial, target, expectedSize: 10, maxAttempts: 2,
      fetch: async () => { calls += 1; return new Response(body('short'), { status: 200 }) },
    })).rejects.toThrow('已重试 2 次')
    expect(calls).toBe(2)
  })
})
