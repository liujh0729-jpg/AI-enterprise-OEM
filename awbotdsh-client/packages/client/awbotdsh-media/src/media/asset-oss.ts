import { createHash, createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { DramaSettings } from '../types.js'
import { buildTosKey, loadTosConfig, presignGet, uploadTosFile } from './tos.js'

const ALIYUN_AK = credentialRef('ALIYUN_OSS_ACCESS_KEY_ID')
const ALIYUN_SK = credentialRef('ALIYUN_OSS_ACCESS_KEY_SECRET')
const ALIYUN_TOKEN = credentialRef('ALIYUN_OSS_SECURITY_TOKEN')
const TENCENT_ID = credentialRef('TENCENT_COS_SECRET_ID')
const TENCENT_KEY = credentialRef('TENCENT_COS_SECRET_KEY')
const TENCENT_TOKEN = credentialRef('TENCENT_COS_SESSION_TOKEN')

export type AssetChannel = 'local' | 'aliyun' | 'tencent' | 'tos'

/** 资产外链预签名 URL 的默认有效期（秒）：24 小时，与旧版行为一致。 */
export const ASSET_URL_TTL_SECONDS = 86400

export interface ExternalUploadResult {
  url: string
  key: string
  channel: AssetChannel
  /** 本次预签名 URL 的有效期策略（秒），随 key/通道一起记入台账，读取时据此重签。 */
  ttl: number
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

function contentTypeOf(file: string): string {
  const ext = extname(file).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.mp4') return 'video/mp4'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.mov') return 'video/quicktime'
  if (ext === '.mp3') return 'audio/mpeg'
  if (ext === '.wav') return 'audio/wav'
  if (ext === '.srt' || ext === '.txt' || ext === '.md') return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

function encodePath(key: string): string {
  return key
    .split('/')
    .filter(segment => segment && segment !== '.' && segment !== '..')
    .map(segment => encodeURIComponent(segment))
    .join('/')
}

function safeRelative(projectId: string, relative: string): string {
  const project = (projectId || 'project').replace(/[^A-Za-z0-9\u4e00-\u9fa5._-]/g, '-').slice(0, 80)
  const clean = relative.replace(/\\/g, '/').replace(/^\/+/, '')
  return `${project}/${clean}`
}

function hmac(key: string | Buffer, value: string, algorithm: 'sha1' | 'sha256'): Buffer {
  return createHmac(algorithm, key).update(value).digest()
}

function base64Hmac(secret: string, value: string): string {
  return hmac(secret, value, 'sha1').toString('base64')
}

/* ── 阿里云 OSS（V1 签名） ───────────────────────────────── */

export interface AliyunConfig {
  region: string
  bucket: string
  endpoint: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string
  securityToken: string
}

async function loadAliyun(ctx: Context, settings: DramaSettings): Promise<AliyunConfig | null> {
  if (!settings.aliyunOssBucket.trim()) return null
  const accessKeyId = await credential(ctx, ALIYUN_AK, 'ALIYUN_OSS_ACCESS_KEY_ID')
  const secretAccessKey = await credential(ctx, ALIYUN_SK, 'ALIYUN_OSS_ACCESS_KEY_SECRET')
  if (!accessKeyId || !secretAccessKey) return null
  const region = settings.aliyunOssRegion || 'cn-hangzhou'
  const endpoint = (settings.aliyunOssEndpoint || `https://oss-${region}.aliyuncs.com`).replace(/\/+$/, '')
  const prefix = (settings.aliyunOssPrefix || 'drama-assets/').replace(/^\/+/, '').replace(/\/?$/, '/')
  return {
    region,
    bucket: settings.aliyunOssBucket.trim(),
    endpoint,
    prefix,
    accessKeyId,
    secretAccessKey,
    securityToken: await credential(ctx, ALIYUN_TOKEN, 'ALIYUN_OSS_SECURITY_TOKEN'),
  }
}

function aliyunKey(config: AliyunConfig, projectId: string, relative: string): string {
  return `${config.prefix}${safeRelative(projectId, relative)}`
}

function aliyunBase(config: AliyunConfig): string {
  const url = new URL(config.endpoint)
  const host = url.host.startsWith(`${config.bucket}.`) ? url.host : `${config.bucket}.${url.host}`
  return `${url.protocol}//${host}`
}

async function aliyunUpload(config: AliyunConfig, key: string, body: Buffer): Promise<void> {
  const date = new Date().toUTCString()
  const contentType = contentTypeOf(key)
  const stringToSign = `PUT\n\n${contentType}\n${date}\n/${config.bucket}/${key}`
  const signature = base64Hmac(config.secretAccessKey, stringToSign)
  const headers: Record<string, string> = {
    date,
    'content-type': contentType,
    authorization: `OSS ${config.accessKeyId}:${signature}`,
  }
  if (config.securityToken) headers['x-oss-security-token'] = config.securityToken
  const response = await fetch(`${aliyunBase(config)}/${encodePath(key)}`, {
    method: 'PUT',
    headers,
    body: Uint8Array.from(body),
    signal: AbortSignal.timeout(10 * 60 * 1000),
  })
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    throw new Error(`阿里云 OSS 上传失败（HTTP ${response.status}）${detail ? '：' + detail : ''}`)
  }
}

export function aliyunPresign(config: AliyunConfig, key: string, expires = 86400): string {
  const deadline = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(604800, Math.round(expires)))
  const stringToSign = `GET\n\n\n${deadline}\n/${config.bucket}/${key}`
  const signature = base64Hmac(config.secretAccessKey, stringToSign)
  const query = new URLSearchParams({
    OSSAccessKeyId: config.accessKeyId,
    Expires: String(deadline),
    Signature: signature,
    ...(config.securityToken ? { 'security-token': config.securityToken } : {}),
  })
  return `${aliyunBase(config)}/${encodePath(key)}?${query.toString()}`
}

/* ── 腾讯云 COS（v5 签名） ───────────────────────────────── */

export interface TencentConfig {
  region: string
  bucket: string
  prefix: string
  secretId: string
  secretKey: string
  sessionToken: string
}

async function loadTencent(ctx: Context, settings: DramaSettings): Promise<TencentConfig | null> {
  if (!settings.tencentCosBucket.trim()) return null
  const secretId = await credential(ctx, TENCENT_ID, 'TENCENT_COS_SECRET_ID')
  const secretKey = await credential(ctx, TENCENT_KEY, 'TENCENT_COS_SECRET_KEY')
  if (!secretId || !secretKey) return null
  return {
    region: settings.tencentCosRegion || 'ap-guangzhou',
    bucket: settings.tencentCosBucket.trim(),
    prefix: (settings.tencentCosPrefix || 'drama-assets/').replace(/^\/+/, '').replace(/\/?$/, '/'),
    secretId,
    secretKey,
    sessionToken: await credential(ctx, TENCENT_TOKEN, 'TENCENT_COS_SESSION_TOKEN'),
  }
}

function tencentKey(config: TencentConfig, projectId: string, relative: string): string {
  return `${config.prefix}${safeRelative(projectId, relative)}`
}

function tencentHost(config: TencentConfig): string {
  return `${config.bucket}.cos.${config.region}.myqcloud.com`
}

function tencentSignature(config: TencentConfig, method: 'GET' | 'PUT', path: string, expires: number): string {
  const now = Math.floor(Date.now() / 1000)
  const keyTime = `${now};${expires}`
  const signKey = hmac(config.secretKey, keyTime, 'sha1').toString('hex')
  const headerList = 'host'
  const paramList = ''
  const httpString = `${method.toLowerCase()}\n${path}\n${paramList}\n${headerList}\n`
  const stringToSign = `sha1\n${keyTime}\n${createHash('sha1').update(httpString).digest('hex')}\n`
  const signature = hmac(signKey, stringToSign, 'sha1').toString('hex')
  return `q-sign-algorithm=sha1&q-ak=${config.secretId}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=${headerList}&q-url-param-list=${paramList}&q-signature=${signature}`
}

async function tencentUpload(config: TencentConfig, key: string, body: Buffer): Promise<void> {
  const path = `/${encodePath(key)}`
  const expires = Math.floor(Date.now() / 1000) + 3600
  const auth = tencentSignature(config, 'PUT', path, expires)
  const headers: Record<string, string> = {
    authorization: auth,
    'content-type': contentTypeOf(key),
  }
  if (config.sessionToken) headers['x-cos-security-token'] = config.sessionToken
  const response = await fetch(`https://${tencentHost(config)}${path}`, {
    method: 'PUT',
    headers,
    body: Uint8Array.from(body),
    signal: AbortSignal.timeout(10 * 60 * 1000),
  })
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 500)
    throw new Error(`腾讯云 COS 上传失败（HTTP ${response.status}）${detail ? '：' + detail : ''}`)
  }
}

export function tencentPresign(config: TencentConfig, key: string, expiresIn = 86400): string {
  const path = `/${encodePath(key)}`
  const expires = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(604800, Math.round(expiresIn)))
  const auth = tencentSignature(config, 'GET', path, expires)
  const token = config.sessionToken ? `&x-cos-security-token=${encodeURIComponent(config.sessionToken)}` : ''
  return `https://${tencentHost(config)}${path}?${auth}${token}`
}

/* ── 状态、凭据与外链上传 ────────────────────────────────── */

export async function saveAssetChannelCredentials(ctx: Context, input: Record<string, unknown>): Promise<void> {
  const clear = input.clearSecrets === true
  const setOrUnset = async (ref: CredentialRef, value: unknown): Promise<void> => {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text) await ctx.credentials.set(ref, text)
    else if (clear) await ctx.credentials.unset(ref)
  }
  await setOrUnset(ALIYUN_AK, input.aliyunAccessKeyId)
  await setOrUnset(ALIYUN_SK, input.aliyunAccessKeySecret)
  await setOrUnset(ALIYUN_TOKEN, input.aliyunSecurityToken)
  await setOrUnset(TENCENT_ID, input.tencentSecretId)
  await setOrUnset(TENCENT_KEY, input.tencentSecretKey)
  await setOrUnset(TENCENT_TOKEN, input.tencentSessionToken)
}

export async function assetChannelStatus(ctx: Context, settings: DramaSettings): Promise<Record<string, unknown>> {
  const aliyun = await loadAliyun(ctx, settings)
  const tencent = await loadTencent(ctx, settings)
  const tos = await loadTosConfig(ctx, settings)
  const channel = settings.assetChannel
  const localBaseUrl = (settings.assetPublicBaseUrl || '').trim()
  const ready = channel === 'local'
    ? Boolean(localBaseUrl)
    : channel === 'aliyun' ? Boolean(aliyun) : channel === 'tencent' ? Boolean(tencent) : Boolean(tos)
  return {
    channel,
    ready,
    publicBaseUrl: settings.assetPublicBaseUrl,
    detail: channel === 'local'
      ? (localBaseUrl
          ? '本地直连已配置'
          : '本地直连缺少公开地址：本机相对地址无法被外部模型访问，请填写本机可被外部访问的 IPv6/域名地址，或改用对象存储通道')
      : ready ? `${channel} 已配置` : `${channel} 配置不完整：请填写桶与访问密钥`,
    aliyun: {
      region: settings.aliyunOssRegion,
      bucket: settings.aliyunOssBucket,
      endpoint: settings.aliyunOssEndpoint || `https://oss-${settings.aliyunOssRegion}.aliyuncs.com`,
      prefix: settings.aliyunOssPrefix,
      hasAccessKey: Boolean(await credential(ctx, ALIYUN_AK, 'ALIYUN_OSS_ACCESS_KEY_ID')),
      hasSecretKey: Boolean(await credential(ctx, ALIYUN_SK, 'ALIYUN_OSS_ACCESS_KEY_SECRET')),
    },
    tencent: {
      region: settings.tencentCosRegion,
      bucket: settings.tencentCosBucket,
      prefix: settings.tencentCosPrefix,
      hasSecretId: Boolean(await credential(ctx, TENCENT_ID, 'TENCENT_COS_SECRET_ID')),
      hasSecretKey: Boolean(await credential(ctx, TENCENT_KEY, 'TENCENT_COS_SECRET_KEY')),
    },
    tos: {
      enabled: settings.tosEnabled,
      region: settings.tosRegion,
      bucket: settings.tosBucket,
      ready: Boolean(tos),
    },
  }
}

export async function uploadAssetExternal(
  ctx: Context,
  settings: DramaSettings,
  input: { filePath: string; projectId: string; relative: string },
): Promise<ExternalUploadResult> {
  const body = await readFile(input.filePath)
  if (settings.assetChannel === 'aliyun') {
    const config = await loadAliyun(ctx, settings)
    if (!config) throw new Error('阿里云 OSS 未配置：请到「设置 → 创作 → 资产外链」填写桶与密钥')
    const key = aliyunKey(config, input.projectId, input.relative)
    await aliyunUpload(config, key, body)
    return {
      url: aliyunPresign(config, key, ASSET_URL_TTL_SECONDS),
      key,
      channel: 'aliyun',
      ttl: ASSET_URL_TTL_SECONDS,
    }
  }
  if (settings.assetChannel === 'tencent') {
    const config = await loadTencent(ctx, settings)
    if (!config) throw new Error('腾讯云 COS 未配置：请到「设置 → 创作 → 资产外链」填写桶与密钥')
    const key = tencentKey(config, input.projectId, input.relative)
    await tencentUpload(config, key, body)
    return {
      url: tencentPresign(config, key, ASSET_URL_TTL_SECONDS),
      key,
      channel: 'tencent',
      ttl: ASSET_URL_TTL_SECONDS,
    }
  }
  if (settings.assetChannel === 'tos') {
    const config = await loadTosConfig(ctx, settings)
    if (!config) throw new Error('火山 TOS 未配置或未启用：请到「设置 → 创作 → 火山 TOS」填写桶与密钥')
    const key = buildTosKey(config, input.projectId, input.relative)
    const result = await uploadTosFile(ctx, settings, {
      filePath: input.filePath,
      projectId: input.projectId,
      relative: input.relative,
      key,
    })
    return { url: result.url, key, channel: 'tos', ttl: ASSET_URL_TTL_SECONDS }
  }
  throw new Error('当前资产外链通道为本地直连，不需要上传对象存储')
}

/**
 * 按台账里的稳定事实（通道 + 对象 key + 过期策略）重新签名外链。
 * 一个签名器实例内只加载一次各通道配置，供一次列表/批量解析复用。
 * 通道未配置或配置被删除时返回 null，由调用方决定降级方式。
 */
export type AssetUrlSigner = (channel: string, key: string, ttl?: number) => Promise<string | null>

export async function createAssetUrlSigner(ctx: Context, settings: DramaSettings): Promise<AssetUrlSigner> {
  const aliyun = lazy(() => loadAliyun(ctx, settings))
  const tencent = lazy(() => loadTencent(ctx, settings))
  const tos = lazy(() => loadTosConfig(ctx, settings))
  return async (channel, key, ttl = ASSET_URL_TTL_SECONDS) => {
    if (!key) return null
    if (channel === 'aliyun') {
      const config = await aliyun()
      return config ? aliyunPresign(config, key, ttl) : null
    }
    if (channel === 'tencent') {
      const config = await tencent()
      return config ? tencentPresign(config, key, ttl) : null
    }
    if (channel === 'tos') {
      const config = await tos()
      return config ? presignGet(config, key, ttl) : null
    }
    return null
  }
}

/** 单次加载的惰性值，避免批量签名时重复解析同一通道凭据。 */
function lazy<T>(load: () => Promise<T>): () => Promise<T> {
  let started: Promise<T> | null = null
  return () => {
    started ??= load()
    return started
  }
}
