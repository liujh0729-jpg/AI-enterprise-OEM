import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ASSET_NETWORK_DOWNLOAD_TOOL, assetNetworkDownloadTools, networkDownloadOf } from '../src/assets-tools.ts'
import { assetsRoot } from '../src/assets-service.ts'

const SHA = 'a'.repeat(64)
const exec = { signal: new AbortController().signal } as never
/** 工具把相对 destination 解析成插件下载目录内的绝对路径再交给服务。 */
const downloadPath = (relative: string) => resolve(join(assetsRoot(), 'downloads'), relative)

function toolOf(service: object) {
  const tools = assetNetworkDownloadTools(service)
  const tool = tools.find(item => item.name === ASSET_NETWORK_DOWNLOAD_TOOL)
  if (!tool) throw new Error('tool missing')
  return tool
}

describe('asset network download tool', () => {
  it('exposes one uniquely named, deferred tool with a required content hash', () => {
    const tools = assetNetworkDownloadTools({})
    const names = tools.map(item => item.name)
    expect(names).toEqual([ASSET_NETWORK_DOWNLOAD_TOOL])
    expect(new Set(names).size).toBe(names.length)
    const tool = tools[0]
    expect(tool?.deferLoading).toBe(true)
    expect(tool?.parameters).toMatchObject({
      type: 'object',
      required: ['fileSha256'],
      properties: {
        fileSha256: { type: 'string' },
        version: { type: 'integer' },
        destination: { type: 'string' },
      },
    })
  })

  it('passes the hash, version and destination straight to networkDownload', async () => {
    const networkDownload = vi.fn(async () => ({ ok: true, path: '/downloads/a.pdf', sha256: SHA, bytes: 42, pieces: 3, endpoint: 'http://peer' }))
    const value = await toolOf({ networkDownload }).execute({ fileSha256: SHA.toUpperCase(), version: 2, destination: 'reports/a.pdf' }, exec)
    expect(networkDownload).toHaveBeenCalledWith({ fileSha256: SHA, version: 2, destination: downloadPath('reports/a.pdf') })
    expect(value).toEqual({ ok: true, path: '/downloads/a.pdf', sha256: SHA, bytes: 42, pieces: 3, endpoint: 'http://peer' })
  })

  it('omits optional arguments the caller did not pass', async () => {
    const networkDownload = vi.fn(async () => ({ path: '/downloads/a.bin', completed: 4, bytes: 9 }))
    const value = await toolOf({ networkDownload }).execute({ fileSha256: SHA, destination: '' }, exec)
    expect(networkDownload).toHaveBeenCalledWith({ fileSha256: SHA })
    // sha256 回落到入参哈希，pieces 认 completed 别名，空 destination 视为省略
    expect(value).toEqual({ ok: true, path: '/downloads/a.bin', sha256: SHA, bytes: 9, pieces: 4, endpoint: '' })
  })

  it('reports a P2P outage as an actionable failure instead of throwing', async () => {
    const networkDownload = vi.fn(async () => {
      throw new Error('P2P 尚未启动：请稍后重试')
    })
    const value = await toolOf({ networkDownload }).execute({ fileSha256: SHA }, exec) as { ok: boolean; error: string }
    expect(value.ok).toBe(false)
    expect(value.error).toContain('P2P 尚未启动')
    expect(value.error).toContain('共享大数据网络')
  })

  it('adds a peer hint when no member seeds the hash', async () => {
    const networkDownload = vi.fn(async () => ({ ok: false, error: '未找到可用的成员记录' }))
    const value = await toolOf({ networkDownload }).execute({ fileSha256: SHA }, exec) as { ok: boolean; error: string }
    expect(value.ok).toBe(false)
    expect(value.error).toContain('核对 fileSha256 与 version')
  })

  it('adds a digest hint when verification fails', async () => {
    const networkDownload = vi.fn(async () => ({ ok: false, error: 'piece sha256 mismatch' }))
    const value = await toolOf({ networkDownload }).execute({ fileSha256: SHA, version: 1 }, exec) as { ok: boolean; error: string }
    expect(value.error).toContain('SHA-256 校验未通过')
  })

  it('treats a result without a landed path as a failure', async () => {
    const networkDownload = vi.fn(async () => null)
    const value = await toolOf({ networkDownload }).execute({ fileSha256: SHA }, exec) as { ok: boolean; error: string }
    expect(value.ok).toBe(false)
    expect(value.error).toContain('下载未完成')
  })

  it('keeps unknown errors verbatim', async () => {
    const networkDownload = vi.fn(async () => {
      throw new Error('磁盘已满')
    })
    const value = await toolOf({ networkDownload }).execute({ fileSha256: SHA }, exec) as { ok: boolean; error: string }
    expect(value).toEqual({ ok: false, error: '磁盘已满' })
  })

  it('rejects a malformed hash, a non-positive version and a path outside the download directory', async () => {
    const networkDownload = vi.fn(async () => ({ ok: true, path: '/x' }))
    const tool = toolOf({ networkDownload })
    const badHash = await tool.execute({ fileSha256: 'not-a-hash' }, exec) as { error: string }
    expect(badHash.error).toContain('64 位十六进制')
    const badVersion = await tool.execute({ fileSha256: SHA, version: 0 }, exec) as { error: string }
    expect(badVersion.error).toContain('正整数')
    const escape = await tool.execute({ fileSha256: SHA, destination: '../../etc/passwd' }, exec) as { error: string }
    expect(escape.error).toContain('插件下载目录内')
    const dotted = await tool.execute({ fileSha256: SHA, destination: '../x.bin' }, exec) as { error: string }
    expect(dotted.error).toContain('插件下载目录内')
    const absolute = await tool.execute({ fileSha256: SHA, destination: '/etc/passwd' }, exec) as { error: string }
    expect(absolute.error).toContain('插件下载目录内')
    const root = await tool.execute({ fileSha256: SHA, destination: '.' }, exec) as { error: string }
    expect(root.error).toContain('插件下载目录内')
    expect(networkDownload).not.toHaveBeenCalled()
  })

  it('never routes through dispatch when the host lacks networkDownload', async () => {
    const dispatch = vi.fn(async () => ({ ok: true, path: '/x' }))
    const tool = toolOf({ dispatch })
    const value = await tool.execute({ fileSha256: SHA }, exec) as { ok: boolean; error: string }
    expect(value.ok).toBe(false)
    expect(value.error).toContain('未提供 P2P 资产网络下载能力')
    expect(dispatch).not.toHaveBeenCalled()
    expect(networkDownloadOf({ dispatch })).toBeNull()
  })

  it('binds the capability to the service instance', async () => {
    const service = {
      marker: 'service',
      networkDownload(this: { marker: string }, input: { fileSha256: string }) {
        return Promise.resolve({ ok: true, path: `/downloads/${this.marker}-${input.fileSha256.length}` })
      },
    }
    const download = networkDownloadOf(service)
    await expect(download?.({ fileSha256: SHA })).resolves.toEqual({ ok: true, path: '/downloads/service-64' })
  })
})
