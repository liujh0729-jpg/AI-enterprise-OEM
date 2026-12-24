import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { listOllamaModels, normalizeModelName, pullOllamaModel, removeOllamaModel } from '../../src/local-compute/runtime/models.js'

/** 本机假 Ollama：真实的 HTTP 往返，覆盖请求方法、路径与 JSON。 */
let server: Server
let base = ''
const deleted: string[] = []

beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.end(JSON.stringify({ models: [{ name: 'qwen2.5:0.5b', size: 123, modified_at: '2026-12-01T00:00:00Z' }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/api/pull') {
      // 流式响应：两行进度再结束，覆盖逐行解析。
      res.end([
        JSON.stringify({ status: 'pulling manifest' }),
        JSON.stringify({ status: 'downloading', completed: 50, total: 100 }),
        JSON.stringify({ status: 'success' }),
        '',
      ].join('\n'))
      return
    }
    if (req.method === 'DELETE' && req.url === '/api/delete') {
      let body = ''
      req.on('data', (chunk: Buffer) => { body += chunk.toString() })
      req.on('end', () => {
        deleted.push((JSON.parse(body) as { model: string }).model)
        res.end('{}')
      })
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('Ollama 模型管理（真实 HTTP）', () => {
  it('列出模型并读取大小与时间', async () => {
    await expect(listOllamaModels(base)).resolves.toEqual([
      { name: 'qwen2.5:0.5b', sizeBytes: 123, modifiedAt: '2026-12-01T00:00:00Z' },
    ])
  })

  it('拉取模型解析流式进度并返回最终状态', async () => {
    const progress: Array<{ status: string; completed?: number; total?: number }> = []
    await expect(pullOllamaModel(base, ' qwen2.5:0.5b ', (item) => { progress.push(item) })).resolves.toBe('success')
    expect(progress.map(item => item.status)).toEqual(['pulling manifest', 'downloading', 'success'])
    expect(progress[1]).toMatchObject({ completed: 50, total: 100 })
  })

  it('删除模型发出 DELETE 并带模型名', async () => {
    await removeOllamaModel(base, 'qwen2.5:0.5b')
    expect(deleted).toEqual(['qwen2.5:0.5b'])
  })

  it('拒绝非法模型名与非法地址', async () => {
    expect(() => normalizeModelName('bad name!')).toThrow()
    await expect(listOllamaModels('http://example.com:11434')).rejects.toThrow()
  })
})
