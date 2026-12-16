/**
 * S3 兼容对象存储的最小客户端（AWS Signature V4）。
 *
 * 阿里云 OSS、腾讯云 COS、火山引擎 TOS 都提供 S3 兼容接口：
 *   阿里云  https://s3.oss-{region}.aliyuncs.com
 *   腾讯云  https://cos.{region}.myqcloud.com
 *   火山云  https://tos-s3-{region}.volces.com
 * 三家都只接受 Virtual Hosted-Style（桶名进主机名），签名是标准 SigV4，
 * 因此这里只实现一次，不引入各家的专属 SDK。
 */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'

/** 一家云商的预置项：默认 endpoint 模板与签名 region 的格式。 */
export interface S3ProviderPreset {
  /** S3 兼容 endpoint 模板，`{region}` 替换为地域 id。 */
  endpoint: string
  /** 控制台里地域的展示名，仅用于文案。 */
  regionHint: string
}

/** 三家预置。endpoint 仍可在设置里手改（专有云、内网域名）。 */
export const S3_PROVIDERS = {
  aliyun: { endpoint: 'https://s3.oss-{region}.aliyuncs.com', regionHint: '如 cn-hangzhou' },
  tencent: { endpoint: 'https://cos.{region}.myqcloud.com', regionHint: '如 ap-guangzhou' },
  volcengine: { endpoint: 'https://tos-s3-{region}.volces.com', regionHint: '如 cn-beijing' },
} as const satisfies Record<string, S3ProviderPreset>

/** 一家已配置的对象存储：区域、桶、凭据与可选前缀。 */
export interface S3Config {
  provider: keyof typeof S3_PROVIDERS
  /** 地域 id，同时参与签名。 */
  region: string
  /** 完整 endpoint（https:// 开头，不含桶名）。 */
  endpoint: string
  bucket: string
  /** 对象键前缀，统一规范化为不带首尾斜杠；空串表示桶根。 */
  prefix: string
  accessKeyId: string
  secretAccessKey: string
}

/** 列出的一个对象。 */
export interface S3Object {
  key: string
  size: number
  lastModified: string
}

/** 分片上传阈值与片大小：与 AWS SDK 的默认口径一致（8MB 起传，5MB 一片）。 */
export const S3_MULTIPART_THRESHOLD = 8 * 1024 * 1024
export const S3_PART_SIZE = 5 * 1024 * 1024

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest()
}

/** RFC 3986 单段编码：SigV4 要求除 unreserved 字符外全部转义。 */
function encodeSegment(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** 对象键编码：逐段编码，保留段间斜杠。 */
function encodeKey(key: string): string {
  return key.split('/').map(encodeSegment).join('/')
}

/** 规范化的对象键前缀：去掉首尾斜杠，内部多个斜杠合并。 */
export function normalizePrefix(raw: string): string {
  return raw.trim().replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/')
}

/** 把 endpoint 模板里的 `{region}` 换成实际地域。 */
export function endpointFor(provider: keyof typeof S3_PROVIDERS, region: string): string {
  return S3_PROVIDERS[provider].endpoint.replace('{region}', region)
}

function hostOf(endpoint: string): { origin: string; host: string } {
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('对象存储地址只支持 http/https')
  return { origin: url.origin, host: url.host }
}

/** 一次签名后的请求事实：最终 URL、请求头与签名日期。 */
interface SignedRequest {
  url: string
  headers: Record<string, string>
  amzDate: string
}

/**
 * 构造 SigV4 签名。
 * @param config - 存储配置。
 * @param method - HTTP 方法。
 * @param key - 对象键（不含前缀）；列目录时为空。
 * @param query - 已编码的查询串片段（不含前导 `?`）。
 * @param payloadHash - 请求体的 SHA256 十六进制，或 `UNSIGNED-PAYLOAD`。
 * @param extraHeaders - 参与签名的额外头（content-type 等）。
 * @param date - 签名时间，测试可注入。
 */
function sign(
  config: S3Config,
  method: string,
  key: string,
  query: Record<string, string>,
  payloadHash: string,
  extraHeaders: Record<string, string> = {},
  date: Date = new Date(),
): SignedRequest {
  const { origin, host } = hostOf(config.endpoint)
  const amzDate = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const shortDate = amzDate.slice(0, 8)
  const canonicalUri = '/' + encodeKey(key)
  const entries = Object.entries(query).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const canonicalQuery = entries.map(([k, v]) => `${encodeSegment(k)}=${encodeSegment(v)}`).join('&')
  const baseHeaders: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...extraHeaders,
  }
  const lower = Object.fromEntries(Object.entries(baseHeaders).map(([k, v]) => [k.toLowerCase(), v.trim()]))
  const signedNames = Object.keys(lower).sort()
  const canonicalHeaders = signedNames.map(name => `${name}:${lower[name]}\n`).join('')
  const signedHeaders = signedNames.join(';')
  const canonicalRequest = [method, canonicalUri || '/', canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n')
  const scope = `${shortDate}/${config.region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, shortDate), config.region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex')
  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  const headers: Record<string, string> = { ...baseHeaders, authorization }
  delete headers.host
  const search = canonicalQuery ? `?${canonicalQuery}` : ''
  // 主机名带桶：阿里云 / 腾讯云 / 火山云都只支持 Virtual Hosted-Style。
  const bucketHost = `${config.bucket}.${host}`
  return { url: `${origin.replace(host, bucketHost)}${canonicalUri || '/'}${search}`, headers, amzDate }
}

/** SigV4 的请求体哈希：小文件直接摘要，大文件走分片时用 `UNSIGNED-PAYLOAD`。 */
function payloadHashOf(body: Uint8Array | string | undefined): string {
  return body === undefined ? sha256Hex('') : sha256Hex(body)
}

/** 一次对象存储请求的可读失败：带 HTTP 状态与云端返回的错误码。 */
export class S3Error extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
    this.name = 'S3Error'
  }
}

/** 把 XML 响应里的一对标签读出来；对象存储的错误体与列目录结果都够用。 */
function xmlTag(xml: string, tag: string): string {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)
  return match?.[1] ?? ''
}

function xmlAll(xml: string, tag: string): string[] {
  return Array.from(xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g')), match => match[1] ?? '')
}

function decodeXml(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

/**
 * 发一次请求并收口错误。
 * @returns 成功时的正文文本；2xx 以外的状态抛 {@link S3Error}。
 */
async function send(signed: SignedRequest, method: string, body?: Uint8Array, signal?: AbortSignal): Promise<string> {
  const init: RequestInit = {
    method,
    headers: signed.headers,
    signal: signal ?? AbortSignal.timeout(120_000),
  }
  if (body !== undefined) init.body = new Uint8Array(body)
  const response = await fetch(signed.url, init)
  const text = await response.text().catch(() => '')
  if (!response.ok) {
    const code = xmlTag(text, 'Code') || `HTTP ${response.status}`
    const detail = xmlTag(text, 'Message') || text.slice(0, 200)
    throw new S3Error(response.status, code, `${code}：${detail}`)
  }
  return text
}

/**
 * 连接测试：列出桶根的一个对象，验证凭据、endpoint 与桶名。
 * @returns 通过时返回桶内对象数提示（列目录截断到一条）。
 */
export async function testConnection(config: S3Config, signal?: AbortSignal): Promise<{ ok: true; message: string }> {
  const query = { 'list-type': '2', 'max-keys': '1' }
  const signed = sign(config, 'GET', '', query, sha256Hex(''))
  const text = await send(signed, 'GET', undefined, signal)
  const keys = xmlAll(text, 'Key')
  return { ok: true, message: keys.length ? `连接成功，桶内已有对象（示例：${keys[0]}）` : '连接成功，桶为空或前缀下无对象' }
}

/**
 * 列目录（ListObjectsV2），按前缀分页读全。
 * @param maxKeys - 最多返回条数，超出截断（面板预览用）。
 */
export async function listObjects(config: S3Config, maxKeys: number = 500, signal?: AbortSignal): Promise<S3Object[]> {
  const out: S3Object[] = []
  let token = ''
  do {
    const query: Record<string, string> = { 'list-type': '2', 'max-keys': '1000' }
    if (config.prefix) query.prefix = `${config.prefix}/`
    if (token) query['continuation-token'] = token
    const signed = sign(config, 'GET', '', query, sha256Hex(''))
    const text = await send(signed, 'GET', undefined, signal)
    const blocks = xmlAll(text, 'Contents')
    for (const block of blocks) {
      const key = decodeXml(xmlTag(block, 'Key'))
      if (!key || key.endsWith('/')) continue
      out.push({ key, size: Number(xmlTag(block, 'Size')) || 0, lastModified: xmlTag(block, 'LastModified') })
      if (out.length >= maxKeys) return out
    }
    token = xmlTag(text, 'IsTruncated') === 'true' ? decodeXml(xmlTag(text, 'NextContinuationToken')) : ''
  } while (token)
  return out
}

/** 对象键：前缀 + 文件名，前后都没有多余斜杠。 */
export function objectKey(prefix: string, name: string): string {
  const normalized = normalizePrefix(prefix)
  const clean = name.replace(/^\/+/, '')
  return normalized ? `${normalized}/${clean}` : clean
}

/** 公开读地址（桶为公共读时可直接给模型使用）。 */
export function publicUrl(config: S3Config, key: string): string {
  const { host } = hostOf(config.endpoint)
  return `https://${config.bucket}.${host}/${encodeKey(key)}`
}

/** 预签名分享链接的最长有效期：S3 兼容接口的上限是 7 天。 */
export const S3_MAX_SHARE_EXPIRES = 7 * 24 * 60 * 60

/**
 * 生成带过期时间的只读分享链接（SigV4 预签名 GET）。
 *
 * 链接只在有效期内可用，任何拿到链接的人都能读取该对象，因此分享前要确认内容可以外传。
 * @param config - 存储配置。
 * @param key - 对象键（相对桶，含前缀）。
 * @param expiresSeconds - 有效期（秒），缺省 1 小时，超过 7 天按 7 天处理。
 * @param date - 签名时间，测试可注入。
 * @returns 可直接发给别人的 HTTPS 链接。
 */
export function presignedGetUrl(config: S3Config, key: string, expiresSeconds: number = 3600, date: Date = new Date()): string {
  const expires = Math.min(S3_MAX_SHARE_EXPIRES, Math.max(60, Math.floor(expiresSeconds) || 3600))
  const { origin, host } = hostOf(config.endpoint)
  const amzDate = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const shortDate = amzDate.slice(0, 8)
  const scope = `${shortDate}/${config.region}/s3/aws4_request`
  const canonicalUri = '/' + encodeKey(key)
  // 预签名把凭据与日期放进查询串，只签 host 头。
  const query: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${config.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host',
  }
  const canonicalQuery = Object.entries(query)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeSegment(k)}=${encodeSegment(v)}`)
    .join('&')
  const canonicalRequest = ['GET', canonicalUri, canonicalQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, shortDate), config.region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex')
  const bucketHost = `${config.bucket}.${host}`
  return `${origin.replace(host, bucketHost)}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`
}

/**
 * 上传一个对象：小于阈值单次 PUT，超过阈值走分片上传。
 * 分片上传在失败时尽力 abort，避免留下未完成的半成品。
 * @param filePath - 本机文件。
 * @param key - 对象键（相对桶，含前缀）。
 * @param onProgress - 已上传字节数回调。
 */
export async function putObject(
  config: S3Config,
  filePath: string,
  key: string,
  onProgress?: (sent: number, total: number) => void,
  signal?: AbortSignal,
): Promise<{ key: string; url: string; size: number }> {
  const info = await stat(filePath)
  const total = info.size
  const url = publicUrl(config, key)
  if (total <= S3_MULTIPART_THRESHOLD) {
    const body = await readFile(filePath)
    const signed = sign(config, 'PUT', key, {}, payloadHashOf(body))
    await send(signed, 'PUT', body, signal)
    onProgress?.(total, total)
    return { key, url, size: total }
  }
  // 分片上传：CreateMultipartUpload → UploadPart* → CompleteMultipartUpload。
  const created = sign(config, 'POST', key, { uploads: '' }, sha256Hex(''))
  const createText = await send(created, 'POST', new Uint8Array(), signal)
  const uploadId = xmlTag(createText, 'UploadId')
  if (!uploadId) throw new S3Error(0, 'NoUploadId', '分片上传初始化失败：云端未返回 UploadId')
  const parts: Array<{ etag: string; number: number }> = []
  let sent = 0
  try {
    for (let index = 0, partNumber = 1; index < total; index += S3_PART_SIZE, partNumber += 1) {
      const length = Math.min(S3_PART_SIZE, total - index)
      const part = await readSlice(filePath, index, length)
      const signed = sign(config, 'PUT', key, { partNumber: String(partNumber), uploadId }, payloadHashOf(part))
      const init: RequestInit = { method: 'PUT', headers: signed.headers, body: new Uint8Array(part) }
      if (signal) init.signal = signal
      const response = await fetch(signed.url, init)
      if (!response.ok) throw new S3Error(response.status, 'PartFailed', `分片 ${partNumber} 上传失败（HTTP ${response.status}）`)
      const etag = (response.headers.get('etag') || '').replace(/"/g, '')
      parts.push({ etag, number: partNumber })
      sent += length
      onProgress?.(sent, total)
    }
    const body = new TextEncoder().encode(`<CompleteMultipartUpload>${parts.map(part => `<Part><PartNumber>${part.number}</PartNumber><ETag>"${part.etag}"</ETag></Part>`).join('')}</CompleteMultipartUpload>`)
    const done = sign(config, 'POST', key, { uploadId }, payloadHashOf(body))
    await send(done, 'POST', body, signal)
    return { key, url, size: total }
  } catch (error) {
    // 失败时尽力清理未完成的分片，清理失败不覆盖原始错误。
    await send(sign(config, 'DELETE', key, { uploadId }, sha256Hex('')), 'DELETE').catch(() => undefined)
    throw error
  }
}

/** 删除一个对象。 */
export async function deleteObject(config: S3Config, key: string, signal?: AbortSignal): Promise<void> {
  const signed = sign(config, 'DELETE', key, {}, sha256Hex(''))
  await send(signed, 'DELETE', undefined, signal)
}

/** 生成一个随机键后缀，避免同名覆盖：`name-<uuid8>.ext`。 */
export function uniqueName(name: string): string {
  const dot = name.lastIndexOf('.')
  const suffix = randomUUID().slice(0, 8)
  return dot > 0 ? `${name.slice(0, dot)}-${suffix}${name.slice(dot)}` : `${name}-${suffix}`
}

function readSlice(filePath: string, start: number, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const stream = createReadStream(filePath, { start, end: start + length - 1 })
    stream.on('data', chunk => chunks.push(Buffer.from(chunk)))
    stream.on('end', () => { resolve(Buffer.concat(chunks)) })
    stream.on('error', reject)
  })
}
