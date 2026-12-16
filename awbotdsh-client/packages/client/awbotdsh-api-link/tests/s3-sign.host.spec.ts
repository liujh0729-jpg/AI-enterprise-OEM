/**
 * S3 兼容客户端：签名、键规范、列目录与分片上传的行为断言。
 * 云端用桩 fetch，验证请求形状而不是真的访问 OSS。
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  deleteObject, endpointFor, listObjects, normalizePrefix, objectKey, presignedGetUrl, publicUrl, putObject, S3_MAX_SHARE_EXPIRES, S3_MULTIPART_THRESHOLD, S3Error, testConnection,
} from '../src/assets/signing.ts'
import type { S3Config } from '../src/assets/signing.ts'

const config: S3Config = {
  provider: 'aliyun',
  region: 'cn-hangzhou',
  endpoint: 'https://s3.oss-cn-hangzhou.aliyuncs.com',
  bucket: 'demo-bucket',
  prefix: 'assets',
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'secret',
}

const dirs: string[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempFile(name: string, size: number): string {
  const dir = mkdtempSync(join(tmpdir(), 's3-sign-'))
  dirs.push(dir)
  const file = join(dir, name)
  writeFileSync(file, Buffer.alloc(size, 7))
  return file
}

/** fetch 的第一个实参可能是字符串、URL 或 Request；这里统一取出请求地址。 */
function requestUrl(url: string | URL | Request): string {
  if (typeof url === 'string') return url
  return url instanceof URL ? url.href : url.url
}

function stubFetch(handler: (url: string, init: RequestInit) => Response): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => handler(requestUrl(url), init ?? {}))
  vi.stubGlobal('fetch', mock)
  return mock
}

describe('S3 兼容客户端', () => {
  it('三家云商的默认 endpoint 只差地域模板', () => {
    expect(endpointFor('aliyun', 'cn-hangzhou')).toBe('https://s3.oss-cn-hangzhou.aliyuncs.com')
    expect(endpointFor('tencent', 'ap-guangzhou')).toBe('https://cos.ap-guangzhou.myqcloud.com')
    expect(endpointFor('volcengine', 'cn-beijing')).toBe('https://tos-s3-cn-beijing.volces.com')
  })

  it('前缀与对象键规范化后不出现重复或首尾斜杠', () => {
    expect(normalizePrefix(' /a//b/ ')).toBe('a/b')
    expect(objectKey('a/b', '/pic.png')).toBe('a/b/pic.png')
    expect(objectKey('', 'pic.png')).toBe('pic.png')
    expect(publicUrl(config, 'a b/图.png')).toBe('https://demo-bucket.s3.oss-cn-hangzhou.aliyuncs.com/a%20b/%E5%9B%BE.png')
  })

  it('连接测试列出桶根并在失败时带回云端错误码', async () => {
    const ok = stubFetch((url) => {
      expect(url).toContain('demo-bucket.s3.oss-cn-hangzhou.aliyuncs.com')
      expect(url).toContain('list-type=2')
      return new Response('<ListBucketResult><Contents><Key>hello.txt</Key><Size>3</Size></Contents></ListBucketResult>', { status: 200 })
    })
    await expect(testConnection(config)).resolves.toMatchObject({ ok: true })
    expect(ok).toHaveBeenCalledOnce()
    stubFetch(() => new Response('<Error><Code>AccessDenied</Code><Message>denied</Message></Error>', { status: 403 }))
    await expect(testConnection(config)).rejects.toBeInstanceOf(S3Error)
    await expect(testConnection(config)).rejects.toThrow('AccessDenied：denied')
  })

  it('列目录按前缀分页读完并跳过目录占位对象', async () => {
    let page = 0
    stubFetch(() => {
      page += 1
      const body = page === 1
        ? '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>tok</NextContinuationToken><Contents><Key>assets/a.png</Key><Size>10</Size><LastModified>2026-01-01</LastModified></Contents><Contents><Key>assets/</Key><Size>0</Size></Contents></ListBucketResult>'
        : '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>assets/b.png</Key><Size>20</Size></Contents></ListBucketResult>'
      return new Response(body, { status: 200 })
    })
    const objects = await listObjects(config)
    expect(objects.map(item => item.key)).toEqual(['assets/a.png', 'assets/b.png'])
    expect(page).toBe(2)
  })

  it('小文件单次 PUT，请求带 SigV4 授权头', async () => {
    const file = tempFile('small.txt', 1024)
    const mock = stubFetch(() => new Response('', { status: 200 }))
    const result = await putObject(config, file, 'assets/small.txt')
    expect(result.size).toBe(1024)
    const init = mock.mock.calls[0]?.[1] as RequestInit
    const headers = init.headers as Record<string, string>
    expect(headers.authorization).toMatch(new RegExp(
      '^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/\\d{8}/cn-hangzhou/s3/aws4_request, '
      + 'SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$',
    ))
    expect(headers['x-amz-content-sha256']).toBe(createHash('sha256').update(Buffer.alloc(1024, 7)).digest('hex'))
  })

  it('超过阈值的文件走分片上传并逐片签名', async () => {
    const file = tempFile('big.bin', S3_MULTIPART_THRESHOLD + 1)
    const mock = stubFetch((url, init) => {
      if (String(init.method) === 'POST' && url.includes('uploads')) return new Response('<InitiateMultipartUploadResult><UploadId>U1</UploadId></InitiateMultipartUploadResult>', { status: 200, headers: {} })
      if (String(init.method) === 'PUT') return new Response('', { status: 200, headers: { etag: '"etag-1"' } })
      return new Response('<CompleteMultipartUploadResult/>', { status: 200 })
    })
    const progress: number[] = []
    const result = await putObject(config, file, 'assets/big.bin', sent => progress.push(sent))
    expect(result.size).toBe(S3_MULTIPART_THRESHOLD + 1)
    expect(mock.mock.calls.filter(call => (call[1] as RequestInit).method === 'PUT')).toHaveLength(2)
    expect(progress.at(-1)).toBe(S3_MULTIPART_THRESHOLD + 1)
    const complete = mock.mock.calls.at(-1)?.[1] as RequestInit
    expect(new TextDecoder().decode(complete.body as Uint8Array)).toContain('<ETag>"etag-1"</ETag>')
  })

  it('分片失败时尽力 abort 并保留原始错误', async () => {
    const file = tempFile('big.bin', S3_MULTIPART_THRESHOLD + 1)
    const methods: string[] = []
    stubFetch((url, init) => {
      methods.push(String(init.method))
      if (String(init.method) === 'POST' && url.includes('uploads')) return new Response('<UploadId>U1</UploadId>', { status: 200 })
      if (String(init.method) === 'PUT') return new Response('', { status: 500 })
      return new Response('', { status: 204 })
    })
    await expect(putObject(config, file, 'assets/big.bin')).rejects.toThrow('分片 1 上传失败')
    expect(methods.at(-1)).toBe('DELETE')
  })

  it('删除对象发出 DELETE', async () => {
    const mock = stubFetch(() => new Response(null, { status: 204 }))
    await deleteObject(config, 'assets/a.png')
    expect((mock.mock.calls[0]?.[1] as RequestInit).method).toBe('DELETE')
  })

  it('分享链接是带有效期的预签名 GET，有效期有上下界', () => {
    const date = new Date('2026-12-14T00:00:00.000Z')
    const url = presignedGetUrl(config, 'assets/图 1.png', 3600, date)
    const parsed = new URL(url)
    expect(parsed.host).toBe('demo-bucket.s3.oss-cn-hangzhou.aliyuncs.com')
    expect(parsed.pathname).toBe('/assets/%E5%9B%BE%201.png')
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('3600')
    expect(parsed.searchParams.get('X-Amz-Date')).toBe('20261214T000000Z')
    expect(parsed.searchParams.get('X-Amz-SignedHeaders')).toBe('host')
    expect(parsed.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
    // 超过上限按 7 天，过小按 60 秒。
    expect(new URL(presignedGetUrl(config, 'k', 99999999, date)).searchParams.get('X-Amz-Expires')).toBe(String(S3_MAX_SHARE_EXPIRES))
    expect(new URL(presignedGetUrl(config, 'k', 1, date)).searchParams.get('X-Amz-Expires')).toBe('60')
  })
})
