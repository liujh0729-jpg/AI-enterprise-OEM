import { createHash, createHmac } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { DramaSettings } from '../types.js'

const AK_REF = credentialRef('VOLC_TOS_ACCESS_KEY_ID')
const SK_REF = credentialRef('VOLC_TOS_SECRET_ACCESS_KEY')
const TOKEN_REF = credentialRef('VOLC_TOS_SESSION_TOKEN')

/**
 * 云端资产来源未就绪时的统一可操作提示。
 *
 * 数字资产管理是资产主通道；TOS 只是其中可被显式选择的对象存储来源，
 * 因此文案只指数字资产入口，不把 TOS 当成独立配置来源，也不带本机路径。
 */
export const CLOUD_ASSET_SOURCE_HINT =
  '数字资产管理未配置云端资产来源：请到「设置 → 应用设置 → 数字资产」配置，或在平台绑定后使用。'

export interface TosConfig {
  enabled: boolean
  region: string
  bucket: string
  endpoint: string
  prefix: string
  publicBaseUrl: string
  useForVideoFrame: boolean
  accessKeyId: string
  secretAccessKey: string
  sessionToken: string
}

export interface TosStatus {
  enabled: boolean
  ready: boolean
  /**
   * 是否为当前生效的云端资产来源。
   *
   * TOS 不再是独立配置来源：只有用户在数字资产管理里把资产来源显式选为 TOS，
   * 且桶名与访问密钥齐全时才生效；否则已保存字段只作回显。
   */
  effective: boolean
  region: string
  bucket: string
  endpoint: string
  prefix: string
  publicBaseUrl: string
  useForVideoFrame: boolean
  hasAccessKey: boolean
  hasSecretKey: boolean
  hasSessionToken: boolean
  detail: string
}

async function credential(ctx: Context, ref: CredentialRef, env: string): Promise<string> {
  try {
    const hit = await ctx.credentials.resolve(ref)
    const value = (hit?.value ?? '').trim()
    if (value) return value
  } catch {
    // 凭据服务不可用时回退环境变量
  }
  return (process.env[env] ?? '').trim()
}

export async function loadTosConfig(ctx: Context, settings: DramaSettings): Promise<TosConfig | null> {
  if (!settings.tosEnabled || !settings.tosBucket.trim()) return null
  const accessKeyId = await credential(ctx, AK_REF, 'VOLC_TOS_ACCESS_KEY_ID')
  const secretAccessKey = await credential(ctx, SK_REF, 'VOLC_TOS_SECRET_ACCESS_KEY')
  if (!accessKeyId || !secretAccessKey) return null
  const region = settings.tosRegion || 'cn-beijing'
  const endpoint = (settings.tosEndpoint || `https://tos-s3-${region}.volces.com`).replace(/\/+$/, '')
  const prefix = (settings.tosPrefix || 'drama/').replace(/^\/+/, '').replace(/\/?$/, '/')
  return {
    enabled: true,
    region,
    bucket: settings.tosBucket.trim(),
    endpoint,
    prefix,
    publicBaseUrl: (settings.tosPublicBaseUrl || '').replace(/\/+$/, ''),
    useForVideoFrame:  settings.tosUseForVideoFrame,
    accessKeyId,
    secretAccessKey,
    sessionToken: await credential(ctx, TOKEN_REF, 'VOLC_TOS_SESSION_TOKEN'),
  }
}

export async function tosStatus(ctx: Context, settings: DramaSettings): Promise<TosStatus> {
  const hasAccessKey = Boolean(await credential(ctx, AK_REF, 'VOLC_TOS_ACCESS_KEY_ID'))
  const hasSecretKey = Boolean(await credential(ctx, SK_REF, 'VOLC_TOS_SECRET_ACCESS_KEY'))
  const hasSessionToken = Boolean(await credential(ctx, TOKEN_REF, 'VOLC_TOS_SESSION_TOKEN'))
  const config = await loadTosConfig(ctx, settings)
  // 已保存字段始终回显；`ready` 表示配置齐全，`effective` 表示它是否真是当前云端资产来源。
  const selected = settings.assetChannel === 'tos'
  const base = {
    enabled: settings.tosEnabled,
    effective: selected && Boolean(config),
    region: settings.tosRegion || 'cn-beijing',
    bucket: settings.tosBucket || '',
    endpoint: (settings.tosEndpoint || `https://tos-s3-${settings.tosRegion || 'cn-beijing'}.volces.com`).replace(/\/+$/, ''),
    prefix: settings.tosPrefix || 'drama/',
    publicBaseUrl: settings.tosPublicBaseUrl || '',
    useForVideoFrame:  settings.tosUseForVideoFrame,
    hasAccessKey,
    hasSecretKey,
    hasSessionToken,
  }
  if (!selected) {
    return {
      ...base,
      ready: false,
      detail: settings.tosBucket.trim() || hasAccessKey
        ? '已保存 TOS 配置，但当前不是生效来源：请在「设置 → 应用设置 → 数字资产」把资产来源选为火山 TOS，或绑定平台后使用平台资产。'
        : CLOUD_ASSET_SOURCE_HINT,
    }
  }
  if (!settings.tosEnabled) return { ...base, ready: false, detail: `TOS 未启用。${CLOUD_ASSET_SOURCE_HINT}` }
  if (!settings.tosBucket.trim()) return { ...base, ready: false, detail: `还没有填写 TOS 桶名。${CLOUD_ASSET_SOURCE_HINT}` }
  if (!hasAccessKey || !hasSecretKey) return { ...base, ready: false, detail: `还没有填写 TOS Access Key / Secret Key。${CLOUD_ASSET_SOURCE_HINT}` }
  return { ...base, ready: Boolean(config), detail: config ? `TOS 已就绪：${config.bucket}（${config.region}）` : `TOS 配置不完整。${CLOUD_ASSET_SOURCE_HINT}` }
}

export async function saveTosCredentials(
  ctx: Context,
  input: { accessKeyId?: unknown; secretAccessKey?: unknown; sessionToken?: unknown; clearSecrets?: unknown },
): Promise<void> {
  const setOrUnset = async (ref: CredentialRef, value: unknown): Promise<void> => {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text) await ctx.credentials.set(ref, text)
    else if (input.clearSecrets === true) await ctx.credentials.unset(ref)
  }
  await setOrUnset(AK_REF, input.accessKeyId)
  await setOrUnset(SK_REF, input.secretAccessKey)
  await setOrUnset(TOKEN_REF, input.sessionToken)
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function hmac(key: string | Buffer, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest()
}

function hmacHex(key: string | Buffer, value: string): string {
  return createHmac('sha256', key).update(value).digest('hex')
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
}

function encodeKey(key: string): string {
  return key
    .split('/')
    .filter(segment => segment && segment !== '.' && segment !== '..')
    .map(encodeRfc3986)
    .join('/')
}

function endpointInfo(config: TosConfig): { base: string; host: string; path: string } {
  const url = new URL(config.endpoint)
  // TOS 的 S3 兼容接口要求虚拟主机样式：bucket.tos-s3-<region>.volces.com
  const host = url.host.startsWith(`${config.bucket}.`) ? url.host : `${config.bucket}.${url.host}`
  return { base: `${url.protocol}//${host}`, host, path: url.pathname.replace(/\/+$/, '') }
}

function canonicalUri(config: TosConfig, key: string): string {
  const info = endpointInfo(config)
  return `${info.path}/${encodeKey(key)}`.replace(/\/{2,}/g, '/')
}

function scope(config: TosConfig, date: string): string {
  return `${date}/${config.region}/s3/aws4_request`
}

function signingKey(config: TosConfig, date: string): Buffer {
  const kDate = hmac(`AWS4${config.secretAccessKey}`, date)
  const kRegion = hmac(kDate, config.region)
  const kService = hmac(kRegion, 's3')
  return hmac(kService, 'aws4_request')
}

function amzDate(now: Date): { full: string; date: string } {
  const full = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  return { full, date: full.slice(0, 8) }
}

function contentTypeOf(file: string): string {
  const ext = extname(file).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.mp4') return 'video/mp4'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.mp3') return 'audio/mpeg'
  if (ext === '.wav') return 'audio/wav'
  if (ext === '.srt' || ext === '.txt' || ext === '.md') return 'text/plain; charset=utf-8'
  if (ext === '.json') return 'application/json'
  return 'application/octet-stream'
}

async function signedRequest(config: TosConfig, method: 'PUT' | 'DELETE', key: string, body: Buffer): Promise<void> {
  const info = endpointInfo(config)
  const uri = canonicalUri(config, key)
  const now = amzDate(new Date())
  const payloadHash = sha256Hex(method === 'PUT' ? body : '')
  const headers: Record<string, string> = {
    host: info.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': now.full,
  }
  if (method === 'PUT') headers['content-type'] = contentTypeOf(key)
  if (config.sessionToken) headers['x-amz-security-token'] = config.sessionToken
  const signedHeaders = Object.keys(headers).sort().join(';')
  const canonicalHeaders = Object.entries(headers)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name}:${value.trim()}\n`)
    .join('')
  const canonicalRequest = `${method}\n${uri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`
  const stringToSign = `AWS4-HMAC-SHA256\n${now.full}\n${scope(config, now.date)}\n${sha256Hex(canonicalRequest)}`
  const signature = hmacHex(signingKey(config, now.date), stringToSign)
  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope(config, now.date)}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  const sent: Record<string, string> = {
    authorization,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': now.full,
  }
  if (method === 'PUT') sent['content-type'] = contentTypeOf(key)
  if (config.sessionToken) sent['x-amz-security-token'] = config.sessionToken
  const init: RequestInit = {
    method,
    headers: sent,
    signal: AbortSignal.timeout(10 * 60 * 1000),
  }
  if (method === 'PUT') init.body = Uint8Array.from(body)
  const response = await fetch(`${info.base}${uri}`, init)
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    throw new Error(`TOS ${method} ${key} 失败（HTTP ${response.status}）${detail ? '：' + detail : ''}`)
  }
}

export function presignGet(config: TosConfig, key: string, expires = 86400): string {
  const info = endpointInfo(config)
  const uri = canonicalUri(config, key)
  const now = amzDate(new Date())
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${config.accessKeyId}/${scope(config, now.date)}`,
    'X-Amz-Date': now.full,
    'X-Amz-Expires': String(Math.max(60, Math.min(604800, Math.round(expires)))),
    'X-Amz-SignedHeaders': 'host',
  }
  if (config.sessionToken) params['X-Amz-Security-Token'] = config.sessionToken
  const names = Object.keys(params).sort()
  const canonicalQuery = names.map(name => `${encodeRfc3986(name)}=${encodeRfc3986(params[name] ?? '')}`).join('&')
  const canonicalRequest = `GET\n${uri}\n${canonicalQuery}\nhost:${info.host}\n\nhost\nUNSIGNED-PAYLOAD`
  const stringToSign = `AWS4-HMAC-SHA256\n${now.full}\n${scope(config, now.date)}\n${sha256Hex(canonicalRequest)}`
  const signature = hmacHex(signingKey(config, now.date), stringToSign)
  return `${info.base}${uri}?${canonicalQuery}&X-Amz-Signature=${signature}`
}

export function buildTosKey(config: TosConfig, projectId: string, relative: string): string {
  const safeProject = (projectId || 'project').replace(/[^A-Za-z0-9\u4e00-\u9fa5._-]/g, '-').slice(0, 80)
  const clean = relative.replace(/\\/g, '/').replace(/^\/+/, '')
  return `${config.prefix}${safeProject}/${encodeKey(clean)}`
}

export interface TosUploadResult {
  key: string
  url: string
  publicUrl: string
  bucket: string
  region: string
}

/**
 * 读取前把上传源限制在给定根目录内：两侧都取 realpath，符号链接指向外部即视为越界。
 * @param rootDir - 允许读取的根目录（项目目录）。
 * @param filePath - 待上传的源文件。
 */
async function confinedFile(rootDir: string, filePath: string): Promise<string> {
  const root = await realpath(rootDir).catch(() => '')
  const target = await realpath(filePath).catch(() => '')
  if (!root || !target || (target !== root && !target.startsWith(root + sep))) {
    throw new Error('上传源文件越界：只允许项目工作区内的文件')
  }
  const info = await stat(target).catch(() => null)
  if (!info?.isFile()) throw new Error('上传源文件不存在或不是普通文件')
  return target
}

export interface TosUploadInput {
  filePath: string
  projectId: string
  relative: string
  key?: string
  /** 允许读取的根目录；给出时源文件的 realpath 必须落在其中。 */
  rootDir?: string
}

export async function uploadTosFile(
  ctx: Context,
  settings: DramaSettings,
  input: TosUploadInput,
): Promise<TosUploadResult> {
  const config = await loadTosConfig(ctx, settings)
  if (!config) throw new Error(CLOUD_ASSET_SOURCE_HINT)
  const key = input.key || buildTosKey(config, input.projectId, input.relative)
  const source = input.rootDir === undefined ? input.filePath : await confinedFile(input.rootDir, input.filePath)
  const body = await readFile(source)
  await signedRequest(config, 'PUT', key, body)
  const url = presignGet(config, key)
  const publicUrl = config.publicBaseUrl ? `${config.publicBaseUrl}/${encodeKey(key)}` : ''
  return { key, url, publicUrl, bucket: config.bucket, region: config.region }
}

export async function testTos(ctx: Context, settings: DramaSettings): Promise<Record<string, unknown>> {
  const config = await loadTosConfig(ctx, settings)
  if (!config) throw new Error(CLOUD_ASSET_SOURCE_HINT)
  const key = `${config.prefix}_healthcheck/${Date.now()}.txt`
  const body = Buffer.from('AWBotDSH drama TOS healthcheck\n', 'utf8')
  await signedRequest(config, 'PUT', key, body)
  const url = presignGet(config, key, 600)
  await signedRequest(config, 'DELETE', key, Buffer.alloc(0)).catch(() => undefined)
  return { ok: true, bucket: config.bucket, region: config.region, key, url, note: '已上传并删除测试对象' }
}
