import { describe, expect, it, vi } from 'vitest'
import { mediaImportFiles, mediaImportTools, mediaPlatformOf } from '../../src/knowledge/media-import.ts'
import { record } from '../../src/knowledge/narrow.ts'

const service = (upload = vi.fn(async (files: unknown[], title: string) => ({ id: 'job-1', title, status: 'queued', files }))) =>
  ({ imports: { upload } } as never)

/** base64 → UTF-8 文本；替代 Buffer，避免 lint 程序缺少 Node 全局类型。 */
const decodeBase64 = (value: string) =>
  new TextDecoder('utf-8').decode(Uint8Array.from(atob(value), ch => ch.charCodeAt(0)))

describe('knowledge media import', () => {
  it('maps the three covered platforms', () => {
    expect(mediaPlatformOf('xhs')).toBe('xhs')
    expect(mediaPlatformOf('小红书')).toBe('xhs')
    expect(mediaPlatformOf('DY')).toBe('dy')
    expect(mediaPlatformOf('weixin')).toBe('wx')
    expect(mediaPlatformOf('weibo')).toBeNull()
  })

  it('turns a detail reply into one markdown file with source metadata', () => {
    const result = mediaImportFiles({
      data: { title: '秋冬护肤步骤', content: '<p>先清洁，再保湿。</p>', author: '小A', url: 'https://mp.weixin.qq.com/s/1' },
      cost_note: '本次消耗 1 积分',
    }, 'wx', { url: 'https://mp.weixin.qq.com/s/1', tags: ['护肤'] })
    expect(result.count).toBe(1)
    expect(result.costNote).toContain('积分')
    const body = decodeBase64(result.files[0]!.data)
    expect(result.files[0]!.path).toContain('媒体导入/微信公众号')
    expect(body).toContain('秋冬护肤步骤')
    expect(body).toContain('作者：小A')
    expect(body).toContain('https://mp.weixin.qq.com/s/1')
    expect(body).toContain('先清洁，再保湿。')
    expect(body).toContain('"tags":["护肤"]')
  })

  it('turns search items into capped files and skips empty replies', () => {
    const result = mediaImportFiles({
      items: [
        { note_id: 'n1', title: '笔记一', desc: '摘要一', user: { nickname: '作者一' } },
        { note_id: 'n2', title: '笔记二', desc: '摘要二' },
      ],
      cost_note: '本次消耗 1 积分',
    }, 'xhs', {})
    expect(result.count).toBe(2)
    expect(result.files[0]!.path).toContain('笔记一')
    expect(decodeBase64(result.files[0]!.data))
      .toContain('https://www.xiaohongshu.com/explore/n1')
    expect(mediaImportFiles({ items: [] }, 'dy', {}).count).toBe(0)
    expect(mediaImportFiles({ data: {} }, 'dy', {}).count).toBe(0)
    expect(mediaImportFiles(null, 'dy', {}).count).toBe(0)
  })

  it('imports through the existing upload pipeline and reports cost', async () => {
    const upload = vi.fn(async (files: unknown[], title: string) => ({ id: 'job-1', title, status: 'queued', files }))
    const call = vi.fn(async () => ({
      items: [{ title: '笔记', url: 'https://www.xiaohongshu.com/explore/n1', desc: '摘要' }],
      cost_note: '本次消耗 1 积分',
    }))
    const tool = mediaImportTools(service(upload), () => ({ call }))[0]!
    const output = record(JSON.parse(await tool.execute({
      platform: 'xhs',
      keyword: '护肤',
      maxResults: 3,
      tags: '护肤,秋冬',
    }, { signal: new AbortController().signal } as never) as string))
    expect(call).toHaveBeenCalledWith('media_search', 'xhs', 'search', { keyword: '护肤' }, undefined, expect.any(AbortSignal))
    expect(upload).toHaveBeenCalledTimes(1)
    expect(output).toMatchObject({ jobId: 'job-1', platform: 'xhs', importedFiles: 1 })
    expect(output.costNote).toContain('积分')
  })

  it('requires exactly one locator and an available media plugin', async () => {
    const tool = mediaImportTools(service(), () => undefined)[0]!
    await expect(tool.execute({ platform: 'xhs' }, { signal: new AbortController().signal } as never)).rejects.toThrow('二选一')
    const missing = mediaImportTools(service(), () => undefined)[0]!
    await expect(missing.execute({ platform: 'xhs', keyword: '护肤' }, { signal: new AbortController().signal } as never))
      .rejects.toThrow('媒体接口不可用')
  })
})
