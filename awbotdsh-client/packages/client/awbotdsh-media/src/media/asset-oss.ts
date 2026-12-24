import { createHash, createHmac } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { DramaSettings } from '../types.js'
import { normalizeAssetPublicBaseUrl, LOCAL_PUBLIC_URL_REQUIRED } from '../assets/link.js'
import { CLOUD_ASSET_SOURCE_HINT, loadTosConfig, presignGet } from './tos.js'

const ALIYUN_AK = credentialRef('ALIYUN_OSS_ACCESS_KEY_ID')
const ALIYUN_SK = credentialRef('ALIYUN_OSS_ACCESS_KEY_SECRET')
const ALIYUN_TOKEN = credentialRef('ALIYUN_OSS_SECURITY_TOKEN')
const TENCENT_ID = credentialRef('TENCENT_COS_SECRET_ID')
const TENCENT_KEY = credentialRef('TENCENT_COS_SECRET_KEY')
const TENCENT_TOKEN = credentialRef('TENCENT_COS_SESSION_TOKEN')

export type AssetChannel = 'local' | 'aliyun' | 'tencent' | 'tos' | 'platform'

/** 平台数字资产服务（由 awbotdsh-api-link 提供）；未接入时为 undefined。 */
export interface PlatformAssets {
  upload(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{ id: number; url: string }>
  status?(): Promise<{ storageReady: boolean; detail: string }>
  /** 上传到当前生效的云端资产来源（平台云资产或用户绑定的 OSS），返回公网地址。 */
  uploadCloud?(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{
    source: string
    url: string
    id?: number
    key?: string
  }>
  /** 当前生效云端来源的就绪状态。 */
  cloudStatus?(): Promise<{ ready: boolean; detail: string; source: string }>
}

/** 读取平台数字资产服务；未接入（未绑定平台的外壳）时为 undefined。 */
export function platformAssetsOf(ctx: Context): PlatformAssets | undefined {
  const assets: PlatformAssets | undefined = ctx.get('awbotdshPlatformAssets')
  return assets
}

/** 数字资产服务未启用（未接入 api-link 或未挂载服务）时的统一错误。 */
export const DIGITAL_ASSETS_UNAVAILABLE = '数字资产服务不可用：请在插件管理中启用 awbotdsh-api-link'

/** 数字资产服务是否存在且存储就绪；未接入或未就绪都返回 false，不抛错。 */
export async function platformAssetsReady(ctx: Context): Promise<boolean> {
  const assets = platformAssetsOf(ctx)
  if (assets === undefined) return false
  if (assets.status === undefined) return true
  const status = await assets.status().catch(() => undefined)
  return status?.storageReady === true
}

/**
 * 资产外链/上传的唯一入口：解析平台数字资产服务，并确认存储就绪。
 *
 * 资产的去向只由数字资产管理决定：服务存在时只调用它的 upload，
 * 媒体插件自己的 OSS 配置不再决定资产去向，也不作为备选。
 * 未就绪时抛出可操作错误（带上服务的 `detail`）。
 */
export async function requirePlatformAssets(ctx: Context): Promise<PlatformAssets> {
  const assets = platformAssetsOf(ctx)
  if (assets === undefined) throw new Error(DIGITAL_ASSETS_UNAVAILABLE)
  if (assets.status === undefined) return assets
  const status = await assets.status().catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`数字资产服务状态读取失败（${detail}）：请在插件管理中检查 awbotdsh-api-link 的账号绑定`)
  })
  if (status.storageReady) return assets
  throw new Error(`${status.detail.trim() || '数字资产管理存储未就绪'}。${CLOUD_ASSET_SOURCE_HINT}`)
}

/**
 * 当前生效的云端资产（平台云资产或绑定的 OSS）是否就绪；未接入或未就绪都返回 false，不抛错。
 * 官方模型接口需要公网 URL 时，素材必须先经数字资产管理的云资产上传换取地址。
 */
export async function cloudAssetsReady(ctx: Context): Promise<boolean> {
  const assets = platformAssetsOf(ctx)
  if (assets === undefined) return false
  if (assets.cloudStatus !== undefined) {
    const status = await assets.cloudStatus().catch(() => undefined)
    return status?.ready === true
  }
  return await platformAssetsReady(ctx)
}

/**
 * 确认数字资产管理的云端资产就绪；未接入或未就绪时抛出可操作错误。
 * 云资产来源由「数字资产管理 → 设置 → 云端来源」决定（平台云资产或绑定的 OSS）。
 */
export async function requireCloudAssets(ctx: Context): Promise<PlatformAssets> {
  const assets = platformAssetsOf(ctx)
  if (assets === undefined) throw new Error(DIGITAL_ASSETS_UNAVAILABLE)
  if (assets.cloudStatus !== undefined) {
    const status = await assets.cloudStatus().catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`数字资产云资产状态读取失败（${detail}）：请在插件管理中检查 awbotdsh-api-link 的账号绑定`)
    })
    if (status.ready) return assets
    throw new Error(`${status.detail.trim() || '数字资产云资产未就绪'}。${CLOUD_ASSET_SOURCE_HINT}`)
  }
  return await requirePlatformAssets(ctx)
}

/**
 * 把本机文件上传到数字资产管理的云资产，返回模型可读的公网地址。
 *
 * 官方模型接口需要公网 URL 时（图片 JSON `image/images`、视频 `image/images/metadata.content` 等），
 * 这是唯一出口：服务提供 `uploadCloud` 时走当前生效的云端来源（平台云资产或绑定的 OSS），
 * 否则退回平台数字资产的 `upload`。
 * @param ctx - 宿主上下文。
 * @param input - 本机文件路径与展示文件名。
 * @returns 公网地址。
 */
export async function uploadCloudAsset(
  ctx: Context,
  input: { path: string; filename?: string; name?: string; type?: string },
): Promise<string> {
  const assets = await requireCloudAssets(ctx)
  if (assets.uploadCloud !== undefined) {
    const uploaded = await assets.uploadCloud(input)
    const url = (uploaded?.url ?? '').trim()
    if (!url) throw new Error('数字资产云资产上传没有返回公网地址：请检查数字资产管理 → 云端来源配置')
    return url
  }
  const uploaded = await assets.upload(input)
  const url = (uploaded?.url ?? '').trim()
  if (!url) throw new Error('数字资产上传没有返回公网地址：请检查数字资产管理 → 云端来源配置')
  return url
}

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

function encodePath(key: string): string {
  return key
    .split('/')
    .filter(segment => segment && segment !== '.' && segment !== '..')
    .map(segment => encodeURIComponent(segment))
    .join('/')
}

/**
 * 把上传源限制在给定根目录内：两侧都取 realpath，符号链接指向外部即视为越界。
 * 只读项目目录里的文件，不接受任意本机路径。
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


function hmac(key: string | Buffer, value: string, algorithm: 'sha1' | 'sha256'): Buffer {
  return createHmac(algorithm, key).update(value).digest()
}

function base64Hmac(secret: string, value: string): string {
  return hmac(secret, value, 'sha1').toString('base64')
}

/* ── 阿里云 OSS（V1 签名，仅用于读取旧台账条目） ──────── */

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

function aliyunBase(config: AliyunConfig): string {
  const url = new URL(config.endpoint)
  const host = url.host.startsWith(`${config.bucket}.`) ? url.host : `${config.bucket}.${url.host}`
  return `${url.protocol}//${host}`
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
  const assets = platformAssetsOf(ctx)
  const status = assets?.status === undefined ? undefined : await assets.status().catch(() => undefined)
  const unusedNote = '未使用（数字资产管理优先）'
  // 对象存储字段只回显给用户查看/迁移，不再决定资产去向。
  const legacy = {
    aliyun: {
      region: settings.aliyunOssRegion,
      bucket: settings.aliyunOssBucket,
      endpoint: settings.aliyunOssEndpoint || `https://oss-${settings.aliyunOssRegion}.aliyuncs.com`,
      prefix: settings.aliyunOssPrefix,
      hasAccessKey: Boolean(await credential(ctx, ALIYUN_AK, 'ALIYUN_OSS_ACCESS_KEY_ID')),
      hasSecretKey: Boolean(await credential(ctx, ALIYUN_SK, 'ALIYUN_OSS_ACCESS_KEY_SECRET')),
      unused: true,
      note: unusedNote,
    },
    tencent: {
      region: settings.tencentCosRegion,
      bucket: settings.tencentCosBucket,
      prefix: settings.tencentCosPrefix,
      hasSecretId: Boolean(await credential(ctx, TENCENT_ID, 'TENCENT_COS_SECRET_ID')),
      hasSecretKey: Boolean(await credential(ctx, TENCENT_KEY, 'TENCENT_COS_SECRET_KEY')),
      unused: true,
      note: unusedNote,
    },
    tos: {
      enabled: settings.tosEnabled,
      region: settings.tosRegion,
      bucket: settings.tosBucket,
      ready: Boolean(await loadTosConfig(ctx, settings)),
      unused: true,
      note: unusedNote,
    },
  }
  if (assets !== undefined) {
    // 数字资产管理服务存在：通道就是 platform，就绪与否只由它的状态决定。
    const ready = status?.storageReady === true
    const detail = status?.detail.trim() ?? ''
    return {
      channel: 'platform',
      ready,
      publicBaseUrl: settings.assetPublicBaseUrl,
      detail: ready
        ? detail || '平台数字资产已就绪'
        : `${detail || '数字资产管理存储未就绪'}.${CLOUD_ASSET_SOURCE_HINT}`,
      ...legacy,
    }
  }
  // 服务未接入：只剩本地直连；对象存储字段不再作为生效来源。
  // IPv6 直连就是公开地址：空 = 未启用，非法 = 配置错误，合法 = 可用。
  let localBaseUrl = ''
  let localAddressError = ''
  try {
    localBaseUrl = normalizeAssetPublicBaseUrl(settings.assetPublicBaseUrl)
  } catch (error) {
    localAddressError = error instanceof Error ? error.message : String(error)
  }
  return {
    channel: 'local',
    ready: Boolean(localBaseUrl),
    publicBaseUrl: settings.assetPublicBaseUrl,
    detail: localBaseUrl
      ? `IPv6 直连已配置；${DIGITAL_ASSETS_UNAVAILABLE}`
      : localAddressError
        ? `IPv6 直连地址无效：${localAddressError}；${DIGITAL_ASSETS_UNAVAILABLE}`
        : `IPv6 直连缺少公开地址：${LOCAL_PUBLIC_URL_REQUIRED}；${DIGITAL_ASSETS_UNAVAILABLE}`,
    ...legacy,
  }
}

/**
 * 上传资产到数字资产管理的唯一入口。
 *
 * 去向只由数字资产管理决定：不再按媒体插件自己的 OSS 通道分支，也不回退到本地 OSS 字段。
 * 服务未就绪或未接入时抛出可操作错误。
 */
export async function uploadAssetExternal(
  ctx: Context,
  input: { filePath: string; projectId: string; relative: string; rootDir?: string },
): Promise<ExternalUploadResult> {
  const source = input.rootDir === undefined ? input.filePath : await confinedFile(input.rootDir, input.filePath)
  const assets = await requirePlatformAssets(ctx)
  const filename = input.relative.split('/').pop()
  const uploaded = await assets.upload({ path: source, ...(filename ? { filename } : {}) })
  // key 记资产 id（稳定事实），url 是平台给的稳定地址。
  return { url: uploaded.url, key: String(uploaded.id), channel: 'platform', ttl: ASSET_URL_TTL_SECONDS }
}

/**
 * 按台账里的稳定事实（通道 + 对象 key + 过期策略）重新签名外链。
 * 一个签名器实例内只加载一次各通道配置，供一次列表/批量解析复用。
 * 旧对象存储条目的签名器不可用时抛错（由调用方给出可操作提示），不再静默返回 null。
 */
export type AssetUrlSigner = (channel: string, key: string, ttl?: number) => Promise<string | null>

/** 旧对象存储条目的签名器不可用：条目仍可读，但外链需要用户补配置或重新上传。 */
export function legacySignerUnavailable(channel: string): Error {
  return new Error(
    `资产外链无法重新签名：${channel} 通道的签名器不可用，请到「设置 → 创作 → 资产外链」补齐该通道的桶与访问密钥，`
    + '或把素材重新上传到数字资产管理',
  )
}

export function createAssetUrlSigner(ctx: Context, settings: DramaSettings): AssetUrlSigner {
  const aliyun = lazy(() => loadAliyun(ctx, settings))
  const tencent = lazy(() => loadTencent(ctx, settings))
  const tos = lazy(() => loadTosConfig(ctx, settings))
  return async (channel, key, ttl = ASSET_URL_TTL_SECONDS) => {
    if (!key) return null
    if (channel === 'aliyun') {
      const config = await aliyun()
      if (!config) throw legacySignerUnavailable(channel)
      return aliyunPresign(config, key, ttl)
    }
    if (channel === 'tencent') {
      const config = await tencent()
      if (!config) throw legacySignerUnavailable(channel)
      return tencentPresign(config, key, ttl)
    }
    if (channel === 'tos') {
      const config = await tos()
      if (!config) throw legacySignerUnavailable(channel)
      return presignGet(config, key, ttl)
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
