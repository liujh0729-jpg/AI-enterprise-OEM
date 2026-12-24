/**
 * 数字资产管理服务（Host 半）：本地根文件夹 + 云端资产（平台或 OSS）+ P2P 网络资产。
 *
 * 云端只有一个生效源（`cloudSource`）：平台、阿里云 OSS、腾讯云 OSS、火山云 OSS 四选一；
 * 面板查看云端列表时可以临时指定其它来源，不改生效配置。
 * 切换源不会清掉其它源的配置，旧配置保留但不启用。
 * OSS 的 AccessKeySecret 只进本机凭据库，设置里只存 AccessKeyId 与引用。
 * P2P 网络（搜索与下载别人的资产）由用户显式开通后才可用。
 */
import { mkdir, readFile, stat } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import { LocalAssetService, normalizeRoot } from './local.ts'
import type { LocalAsset } from './local.ts'
import {
  endpointFor, listObjects, normalizePrefix, objectKey, presignedGetUrl, putObject, deleteObject, S3_MAX_SHARE_EXPIRES, S3_PROVIDERS, testConnection, uniqueName,
} from './signing.ts'
import type { S3Config } from './signing.ts'
import { ossSecretRef } from '../core/credentials.ts'
import { recordOf, strOf } from '../core/json.js'

/** 生效的云端来源。 */
export type CloudSource = 'platform' | keyof typeof S3_PROVIDERS

export const CLOUD_SOURCES: readonly CloudSource[] = ['platform', 'aliyun', 'tencent', 'volcengine']

/** 资产记录续发间隔：记录 24 小时过期，每小时重发一次足够保持在线。 */
const RENEW_INTERVAL_MS = 60 * 60 * 1000

/** 一个 OSS 源的设置项（不含 Secret）。 */
export interface OssFields {
  region: string
  endpoint: string
  bucket: string
  prefix: string
  accessKeyId: string
}

/** 持久化的数字资产配置。 */
export interface DigitalAssetsConfig {
  /** 本地数字资产的根文件夹；空串表示未选择。 */
  localRoot: string
  /** 开通 P2P 数字资产网络：开通后才能搜索并下载别人共享的资产。 */
  p2pEnabled: boolean
  cloudSource: CloudSource
  /** 按来源分别保存的 OSS 配置，切换来源时原样保留。 */
  oss: Partial<Record<Exclude<CloudSource, 'platform'>, OssFields>>
}

/** 服务读取的实时配置。 */
export interface DigitalAssetsConfigReader {
  read(): DigitalAssetsConfig
  /** 写一个设置路径（相对 digitalAssets 子树），如 ['cloudSource']。 */
  write(path: readonly string[], value: unknown): Promise<void>
}

/** 平台资产台账的分页查询条件。 */
interface PlatformAssetQuery {
  page: number
  pageSize: number
  type?: string
  keyword?: string
}

/** 平台数字资产的读写面，由平台链路存储提供。 */
export interface PlatformAssetOps {
  /** 已绑定平台且会话有效。 */
  ready(): boolean
  upload(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{ id: number; url: string }>
  list(query: PlatformAssetQuery): Promise<{ list: Array<Record<string, unknown>>; total: number }>
  remove(id: number): Promise<void>
}

/** P2P 网络搜索命中的一条资产。 */
export interface P2PAssetHit {
  fileSha256: string
  name: string
  version: number
  size: number
  endpoint: string
  publisher: string
  expiresAt: number
  matched: number
}

/** P2P 命中里可做种的一端；下载端点与展示名从这里取。 */
interface P2PSeed {
  endpoint: string
  publisher: string
  name?: string
  version: number
  size: number
}

/** 一次分片下载请求的入参。 */
interface P2PDownloadHit {
  fileSha256: string
  version: number
  name?: string
  manifest?: unknown
  piecePath?: string
}

/** 一次分片下载的结果。 */
interface P2PDownloadResult {
  ok: boolean
  bytes: number
  name: string
  error?: string
}

/** P2P 能力面：由平台装配层桥接智慧工作的公共服务 `awbotdshP2P`。 */
export interface P2PAssetOps {
  /** 本机 DHT 节点信息；P2P 未启动时为 null。 */
  node(): { peerId: string; peers: number } | null
  /** 按关键词搜索名称索引。 */
  search(keyword: string, limit?: number): Promise<P2PAssetHit[]>
  /** 按哈希找可做种的对端（验签后的主记录）；下载端点与展示名从这里取。 */
  find(fileSha256: string, version?: number): Promise<P2PSeed[]>
  /** 分片下载一条命中到目标路径；sha256 校验通过才算成功。manifest / piecePath 随记录签名发布，旧记录可能没有。 */
  download(hit: P2PDownloadHit, destination: string, onProgress?: (completed: number, total: number) => void): Promise<P2PDownloadResult>
  /** 把本地根目录的一个文件发布为可做种资产记录（含名称索引与清单）。 */
  publish(input: { filePath: string; name: string; endpoint: string }): Promise<{ fileSha256: string; version: number }>
}

/** 面板用的整体状态。 */
export interface AssetsStatus {
  /** 当前本地根目录；未选择时为空串。 */
  localRoot: string
  rootCheck: { path: string; ok: boolean; reason: string } | null
  cloudSource: CloudSource
  /** 各来源的 OSS 设置（Secret 只有是否已配置）。 */
  oss: Partial<Record<Exclude<CloudSource, 'platform'>, OssFields & { secretConfigured: boolean }>>
  platformReady: boolean
  providers: typeof S3_PROVIDERS
  /** P2P 网络：用户是否开通、本机节点是否在网。 */
  p2p: { enabled: boolean; online: boolean; peers: number }
}

/** OSS Secret 的凭据引用名：按来源区分，互不覆盖；名字本身由公共内核统一生成。 */
export function oscSecretRef(provider: Exclude<CloudSource, 'platform'>) {
  return credentialRef(ossSecretRef(provider))
}

function isOssSource(source: CloudSource): source is Exclude<CloudSource, 'platform'> {
  return source !== 'platform'
}

/** Characters a file name may not carry on the supported platforms. */
const ILLEGAL_NAME_CHARS = /[<>:"|?*\u0000-\u001f\u007f]/g

/** Windows device names (`CON`, `NUL.txt`, `COM1`, ...) that cannot be created as files. */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

/**
 * Make one name portable across Win32, macOS and Linux: replace characters a
 * file system rejects, drop the trailing dots/spaces Win32 silently strips, and
 * escape a reserved device name. Returns an empty string when nothing usable
 * is left, so the caller can fall back to the asset hash.
 */
function portableNameOf(name: string): string {
  const cleaned = name.replace(ILLEGAL_NAME_CHARS, '_').replace(/[. ]+$/, '')
  if (cleaned === '') return ''
  return RESERVED_NAME.test(cleaned) ? `_${cleaned}` : cleaned
}

/**
 * Turn a peer-advertised name into one path under `p2p-downloads`.
 * Segments are checked like the asset route's `rel`: a name carrying a drive, a
 * leading separator, an empty/`.`/`..` segment or a NUL is rejected, because
 * `join()` would otherwise resolve outside the download directory.
 * @param raw - the display name from the verified DHT record.
 * @param fileSha256 - the asset hash, used when the name is empty or unusable.
 * @returns the relative download path.
 * @throws when the name would escape the download directory.
 */
function downloadNameOf(raw: string, fileSha256: string): string {
  const fallback = fileSha256.slice(0, 12)
  const text = raw.trim().replace(/\\/g, '/')
  if (text === '') return fallback
  if (text.startsWith('/') || /^[a-zA-Z]:/.test(text)) throw new Error('资产名称包含越界路径，已拒绝下载')
  const segments: string[] = []
  for (const segment of text.split('/')) {
    if (segment === '' || segment === '.' || segment === '..' || segment.includes('\u0000')) throw new Error('资产名称包含越界路径，已拒绝下载')
    if (/^[a-zA-Z]:/.test(segment)) throw new Error('资产名称包含越界路径，已拒绝下载')
    segments.push(segment)
  }
  return portableNameOf(segments.join('_').slice(0, 200)) || fallback
}

function fieldsOf(value: unknown): OssFields {
  const row = recordOf(value)
  return {
    region: strOf(row.region).trim(),
    endpoint: strOf(row.endpoint).trim(),
    bucket: strOf(row.bucket).trim(),
    prefix: normalizePrefix(strOf(row.prefix)),
    accessKeyId: strOf(row.accessKeyId).trim(),
  }
}

/** 把文件大小写成可读文本。 */
export function sizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/**
 * 数字资产服务：面板的全部读写都经这里。
 */
export class AssetsService {
  private readonly local = new LocalAssetService()
  private cache: DigitalAssetsConfig
  private refreshListeners = new Set<() => void>()
  private renewTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly ctx: Context,
    private readonly config: DigitalAssetsConfigReader,
    private readonly platform: PlatformAssetOps,
    private readonly p2p?: P2PAssetOps,
    /** 本机 Web 服务对外地址（做种端点的兜底）。 */
    private readonly servableBase?: () => string,
    /** 共享 P2P 环境配置的只读快照（做种对外地址优先取它）。 */
    private readonly sharedP2P?: () => { advertiseEndpoint?: string } | undefined,
  ) {
    this.cache = config.read()
  }

  /** 启动：装入本地根目录、订阅磁盘变更，并在开通 P2P 时周期性续发资产记录。 */
  init(): void {
    this.cache = this.config.read()
    this.local.setRoot(this.cache.localRoot)
    this.local.onChange(() => {
      for (const listener of this.refreshListeners) listener()
    })
    // DHT 资产记录 24 小时过期；低频续发保证本地文件持续可被搜索到。
    this.renewTimer = setInterval(() => {
      void this.publishRootFiles().catch(() => undefined)
    }, RENEW_INTERVAL_MS)
    this.renewTimer.unref?.()
  }

  /** 订阅磁盘变更后的刷新通知（面板长连接用）。 */
  onLocalChange(listener: () => void): () => void {
    this.refreshListeners.add(listener)
    return () => { this.refreshListeners.delete(listener) }
  }

  /** 释放监听与定时器。 */
  dispose(): void {
    this.local.dispose()
    if (this.renewTimer) clearInterval(this.renewTimer)
    this.renewTimer = null
    this.refreshListeners.clear()
  }

  private async write(path: readonly string[], value: unknown): Promise<void> {
    await this.config.write(path, value)
    // 写入成功后同步内存缓存，避免 volatile 引用短暂滞后返回旧值。
    const next = structuredClone(this.cache)
    let node: Record<string, unknown> = next as unknown as Record<string, unknown>
    for (const key of path.slice(0, -1)) node = node[key] as Record<string, unknown>
    node[path[path.length - 1] as string] = value
    this.cache = next
  }

  /** 面板状态：本地根目录可读性、云端来源、OSS 配置、平台可用性与 P2P 在线情况。 */
  async status(): Promise<AssetsStatus> {
    const oss: AssetsStatus['oss'] = {}
    for (const provider of ['aliyun', 'tencent', 'volcengine'] as const) {
      const fields = fieldsOf(this.cache.oss[provider])
      oss[provider] = { ...fields, secretConfigured: await this.secretOf(provider).then(secret => secret !== '').catch(() => false) }
    }
    const node = this.p2p?.node() ?? null
    return {
      localRoot: this.local.getRoot(),
      rootCheck: await this.local.checkRoot(),
      cloudSource: this.cache.cloudSource,
      oss,
      platformReady: this.platform.ready(),
      providers: S3_PROVIDERS,
      p2p: { enabled: this.cache.p2pEnabled, online: node !== null, peers: node?.peers ?? 0 },
    }
  }

  /** 本地根目录下的全部文件；超出上限时截断。 */
  async listLocal(limit: number = 2000): Promise<LocalAsset[]> {
    return this.local.list(limit)
  }

  /**
   * 设置本地根文件夹（唯一入口）。非法路径在这里报出，不落盘；
   * 已开通 P2P 时保存后立即把根目录下的文件发布为可做种记录。
   * @param raw - 面板提交的路径；空串表示清除。
   */
  async saveRoot(raw: unknown): Promise<{ localRoot: string; published: number }> {
    const value = strOf(raw).trim()
    const root = value ? normalizeRoot(value) : ''
    await this.write(['localRoot'], root)
    this.local.setRoot(root)
    const published = root ? await this.publishRootFiles().catch(() => 0) : 0
    return { localRoot: this.local.getRoot(), published }
  }

  /** 切换云端来源；其它来源的配置原样保留。 */
  async setCloudSource(raw: unknown): Promise<{ cloudSource: CloudSource }> {
    const source = this.pickSource(raw)
    await this.write(['cloudSource'], source)
    return { cloudSource: source }
  }

  /** 校验并返回一个来源；空值回落到当前生效来源。 */
  private pickSource(raw: unknown): CloudSource {
    const value = raw === undefined || raw === null || raw === '' ? this.cache.cloudSource : strOf(raw)
    if (!CLOUD_SOURCES.includes(value as CloudSource)) throw new Error('云端来源只支持 platform / aliyun / tencent / volcengine')
    return value as CloudSource
  }

  /**
   * 保存一个 OSS 来源的连接配置；endpoint 留空时按地域取该云商的 S3 兼容地址。
   * @param provider - 来源。
   * @param input - region / endpoint / bucket / prefix / accessKeyId / secretAccessKey（Secret 可选，空串表示不改）。
   */
  async saveOss(provider: unknown, input: Record<string, unknown>): Promise<{ saved: true }> {
    const source = strOf(provider) as CloudSource
    if (!isOssSource(source)) throw new Error('请选择阿里云、腾讯云或火山云 OSS')
    const region = strOf(input.region).trim()
    if (!region) throw new Error('请填写地域（Region）')
    const bucket = strOf(input.bucket).trim()
    if (!bucket) throw new Error('请填写存储桶（Bucket）')
    const accessKeyId = strOf(input.accessKeyId).trim()
    if (!accessKeyId) throw new Error('请填写 AccessKeyId')
    const endpointRaw = strOf(input.endpoint).trim() || endpointFor(source, region)
    const url = new URL(endpointRaw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Endpoint 只支持 http/https')
    const fields: OssFields = { region, endpoint: url.origin, bucket, prefix: normalizePrefix(strOf(input.prefix)), accessKeyId }
    const secret = strOf(input.secretAccessKey).trim()
    if (secret) {
      const credentials = this.ctx.get('credentials')
      if (!credentials) throw new Error('凭据服务不可用，无法保存 AccessKeySecret')
      await credentials.set(oscSecretRef(source), secret)
    }
    await this.write(['oss', source], fields)
    return { saved: true }
  }

  /** 测试指定来源（缺省当前生效来源）的连接。 */
  async testCloud(provider?: unknown): Promise<{ ok: true; message: string }> {
    const source = provider === undefined || provider === null || provider === '' ? this.cache.cloudSource : this.pickSource(provider)
    if (source === 'platform') {
      if (!this.platform.ready()) throw new Error('还没有绑定平台账号：请先在「账号与余额」完成设备绑定')
      const page = await this.platform.list({ page: 1, pageSize: 1 })
      return { ok: true, message: `平台数字资产可用，共 ${String(page.total)} 个` }
    }
    const config = await this.s3ConfigOf(source)
    return testConnection(config)
  }

  /**
   * 云端资产列表：平台来源读平台台账，OSS 来源列桶。
   * @param query.source - 临时查看的来源；缺省当前生效来源，不改动配置。
   */
  async listCloud(
    query: { source?: unknown; type?: string; keyword?: string } = {},
  ): Promise<{ source: CloudSource; items: Array<Record<string, unknown>>; total: number }> {
    const source = query.source === undefined || query.source === null || query.source === '' ? this.cache.cloudSource : this.pickSource(query.source)
    if (source === 'platform') {
      if (!this.platform.ready()) throw new Error('还没有绑定平台账号：请先完成设备绑定，或切换到 OSS 来源')
      const pageQuery: { page: number; pageSize: number; type?: string; keyword?: string } = { page: 1, pageSize: 100 }
      if (query.type) pageQuery.type = query.type
      if (query.keyword) pageQuery.keyword = query.keyword
      const page = await this.platform.list(pageQuery)
      // 平台行的 fileSize 以 MB 计；统一换算成字节，面板与 OSS 来源同一口径。
      const items = page.list.map((row) => {
        const mb = Number(row.fileSize)
        return {
          ...row,
          ...(Number.isFinite(mb) && mb > 0 ? { size: Math.round(mb * 1024 * 1024) } : {}),
          previewUrl: strOf(row.previewUrl) || strOf(row.url),
        }
      })
      return { source, items, total: page.total }
    }
    const config = await this.s3ConfigOf(source)
    const objects = await listObjects(config, 500)
    const keyword = (query.keyword || '').trim().toLowerCase()
    const items = objects
      .filter(item => !keyword || item.key.toLowerCase().includes(keyword))
      .map(item => ({ key: item.key, name: basename(item.key), size: item.size, modifiedAt: item.lastModified, url: '' }))
    return { source, items, total: items.length }
  }

  /**
   * 把本地文件同步到云端。
   * @param input - 相对本地根目录的路径（`rel`），或直接绝对路径（必须留在根目录内）。
   * @param target - 目标来源；省略时用当前生效来源。
   */
  async upload(input: Record<string, unknown>, target?: unknown): Promise<{ target: CloudSource; id?: number; url: string; key?: string }> {
    const filePath = this.resolveLocalPath(input)
    const source = target === undefined || target === null || target === '' ? this.cache.cloudSource : this.pickSource(target)
    const name = basename(filePath)
    if (source === 'platform') {
      const result = await this.platform.upload({ path: filePath, filename: name })
      return { target: source, id: result.id, url: result.url }
    }
    const config = await this.s3ConfigOf(source)
    const key = objectKey(config.prefix, uniqueName(name))
    const result = await putObject(config, filePath, key)
    return { target: source, key: result.key, url: result.url }
  }

  /**
   * 上传任意受信任的宿主本机文件到当前生效的云端资产来源（平台云资产或用户绑定的 OSS），
   * 返回模型可读的公网地址。
   *
   * 与 {@link upload} 的区别：不要求文件位于「数字资产 → 本地根文件夹」内，供其它插件在调用
   * 需要公网 URL 的官方模型接口前上传生成素材使用。
   * @param filePath - 待上传的绝对路径。
   * @param target - 目标来源；省略时用当前生效来源。
   * @returns 公网地址、来源与云端标识。
   */
  async uploadFile(
    filePath: string,
    target?: unknown,
  ): Promise<{ source: CloudSource; url: string; id?: number; key?: string }> {
    const absolute = resolve(strOf(filePath).trim())
    const info = await stat(absolute).catch(() => null)
    if (!info?.isFile()) throw new Error(`要上传的文件不存在：${absolute}`)
    const source = target === undefined || target === null || target === ''
      ? this.cache.cloudSource
      : this.pickSource(target)
    const name = basename(absolute)
    if (source === 'platform') {
      const result = await this.platform.upload({ path: absolute, filename: name })
      return { source, id: result.id, url: result.url }
    }
    const config = await this.s3ConfigOf(source)
    const key = objectKey(config.prefix, uniqueName(name))
    const result = await putObject(config, absolute, key)
    return { source, key: result.key, url: result.url }
  }

  /**
   * 当前生效云端来源的就绪状态：平台来源看绑定与平台存储状态，绑定 OSS 来源看配置是否完整。
   * @returns `ready`、说明与当前来源。
   */
  async cloudStatus(): Promise<{ ready: boolean; detail: string; source: CloudSource }> {
    const source = this.cache.cloudSource
    if (source === 'platform') {
      if (!this.platform.ready()) {
        return { ready: false, detail: '还没有绑定平台账号：请先在「设置 → 账号与余额」完成设备绑定，或在数字资产管理里切换为绑定的 OSS 来源', source }
      }
      return { ready: true, detail: '平台数字资产已就绪', source }
    }
    try {
      const config = await this.s3ConfigOf(source)
      if (!config.bucket) throw new Error('请先在「数字资产 → 设置」里填写 OSS 存储桶')
      return { ready: true, detail: `已绑定 ${S3_PROVIDERS[source].endpoint.replace('{region}', config.region)} 的云端资产（${config.bucket}）`, source }
    } catch (error) {
      return {
        ready: false,
        detail: `绑定的 OSS 云资产未配置完整：${error instanceof Error ? error.message : String(error)}`,
        source,
      }
    }
  }

  /**
   * 生成云端资产的分享链接。
   *
   * 平台来源返回台账里的公开地址；OSS 来源用 SigV4 预签名，链接带过期时间。
   * @param input - 平台来源用 `id`；OSS 来源用 `key`；`source` 缺省当前生效来源；`expires` 为秒数。
   */
  async share(input: Record<string, unknown>): Promise<{ source: CloudSource; url: string; expiresAt?: string }> {
    const source = input.source === undefined || input.source === null || input.source === ''
      ? this.cache.cloudSource
      : this.pickSource(input.source)
    if (source === 'platform') {
      if (!this.platform.ready()) throw new Error('还没有绑定平台账号：请先完成设备绑定，或切换到 OSS 来源')
      const page = await this.platform.list({ page: 1, pageSize: 500 })
      const id = Number(input.id)
      const row = Number.isInteger(id) ? page.list.find(item => Number(item.id) === id) : undefined
      const url = strOf(row?.url) || strOf(row?.previewUrl)
      if (!url) throw new Error('该资产没有可分享的公开地址：平台存储未返回链接')
      return { source, url }
    }
    const key = strOf(input.key).trim()
    if (!key) throw new Error('缺少要分享的对象键')
    const config = await this.s3ConfigOf(source)
    const seconds = Math.min(S3_MAX_SHARE_EXPIRES, Math.max(60, Math.floor(Number(input.expires) || 3600)))
    const url = presignedGetUrl(config, key, seconds)
    return { source, url, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() }
  }

  /**
   * 删除云端资产。
   * @param input - 平台来源用 `id`；OSS 来源用 `key`；`source` 缺省当前生效来源。
   */
  async deleteCloud(input: Record<string, unknown>): Promise<{ deleted: boolean }> {
    const source = this.pickSource(input.source)
    if (source === 'platform') {
      // 平台资产编号可能为字符串或负数（如 '-3'），原样校验后交给平台。
      const raw = strOf(input.id)
      const id = Number(raw)
      if (!raw || !Number.isFinite(id) || id === 0) throw new Error('缺少要删除的平台资产 id')
      await this.platform.remove(id)
      return { deleted: true }
    }
    const key = strOf(input.key)
    if (!key) throw new Error('缺少要删除的对象键')
    const config = await this.s3ConfigOf(source)
    await deleteObject(config, key)
    return { deleted: true }
  }

  /** 开通 / 关闭 P2P 数字资产网络；开通时把根目录现有文件发布为可做种记录，关闭时只改生效项。 */
  async setP2PEnabled(raw: unknown): Promise<{ p2pEnabled: boolean; published: number }> {
    const enabled = raw === true || strOf(raw) === 'true'
    await this.write(['p2pEnabled'], enabled)
    const published = enabled ? await this.publishRootFiles().catch(() => 0) : 0
    return { p2pEnabled: enabled, published }
  }

  /**
   * 把本地根目录下的文件发布为可做种资产记录（含名称索引与分片清单），让 P2P 搜索能找到它们。
   * @returns 成功发布的文件数；单个文件失败只记日志，不中断其余文件。
   */
  async publishRootFiles(): Promise<number> {
    if (!this.p2p || !this.cache.p2pEnabled) return 0
    const root = this.local.getRoot()
    if (!root) return 0
    const endpoint = this.seedEndpoint()
    if (!endpoint) return 0
    const items = (await this.local.list()).filter(item => item.kind === 'file')
    let published = 0
    for (const item of items) {
      try {
        await this.p2p.publish({ filePath: item.path, name: item.name, endpoint })
        published += 1
      } catch {
        /* 单文件失败（权限、正在写入等）不影响其它文件的发布 */
      }
    }
    return published
  }

  /** 本机做种端点：优先共享 P2P 配置的对外地址，否则用本地 Web 服务地址。 */
  seedEndpoint(): string {
    const advertised = (this.sharedP2P?.()?.advertiseEndpoint ?? '').trim()
    if (advertised && /^https?:\/\//i.test(advertised)) return advertised.replace(/\/+$/, '')
    const base = this.servableBase?.().trim() ?? ''
    return /^https?:\/\//i.test(base) ? base.replace(/\/+$/, '') : ''
  }

  /** P2P 搜索前置校验：开通、服务在场、节点在网，逐级给出可行动的提示。 */
  private requireP2P(): P2PAssetOps {
    if (!this.p2p) throw new Error('P2P 服务未就绪：请启用「智慧工作」插件，并在「环境监测 → P2P」确认服务在线')
    if (!this.cache.p2pEnabled) throw new Error('尚未开通 P2P 网络：请在「数字资产 → 设置」开通（人人为我，我为人人）')
    return this.p2p
  }

  /** 按关键词搜索 P2P 网络上的共享资产。 */
  async searchP2P(raw: unknown): Promise<{ items: P2PAssetHit[] }> {
    const keyword = strOf(raw).trim()
    if (!keyword) throw new Error('请输入搜索关键词')
    const items = await this.requireP2P().search(keyword)
    return { items }
  }

  /**
   * 下载一条 P2P 命中到本地根目录的 `p2p-downloads` 子文件夹，sha256 校验通过才算成功。
   * 面板只提交 `fileSha256`（+ 可选 `version`）；做种端点与展示名一律从验签后的
   * DHT 主记录解析，落盘位置由宿主决定，面板指定不了。
   */
  async downloadP2P(input: Record<string, unknown>, onProgress?: (done: number, total: number) => void): Promise<{ ok: boolean; path: string; bytes: number; name: string }> {
    const ops = this.requireP2P()
    const fileSha256 = strOf(input.fileSha256).trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(fileSha256)) throw new Error('缺少有效的资产文件哈希')
    const version = Number.isInteger(Number(input.version)) && Number(input.version) > 0 ? Number(input.version) : undefined
    const root = this.local.getRoot()
    if (!root) throw new Error('请先在「设置」里选择本地根文件夹')
    if (!(await this.local.checkRoot())?.ok) throw new Error(`本地根文件夹不可用：${root}`)
    const seeders = await ops.find(fileSha256, version)
    const seeder = seeders.find(item => /^https?:\/\//i.test(item.endpoint))
    if (!seeder) throw new Error('网络中已找不到这份资产：可能已过期或对方已停止共享')
    const name = downloadNameOf(strOf(seeder.name), fileSha256)
    // 0700 keeps the downloaded peer content private to the owner (same rule as the state writers).
    const directory = join(root, 'p2p-downloads')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const destination = join(directory, name)
    const result = await ops.download({ fileSha256, version: version ?? 1 }, destination, onProgress)
    if (!result.ok) throw new Error(`下载失败：${result.error || '分片校验未通过'}`)
    // 下载到根目录后立即把自己也发布为做种来源，别人也能从你这里取。
    await this.publishRootFiles().catch(() => 0)
    return { ok: true, path: destination, bytes: result.bytes, name: result.name || name }
  }

  /** 读取一个文件用于预览（仅限同步根目录内的文本/小文件）。 */
  async readLocal(input: Record<string, unknown>): Promise<{ path: string; text: string }> {
    const filePath = this.resolveLocalPath(input)
    const bytes = await readFile(filePath)
    if (bytes.length > 256 * 1024) throw new Error('文件超过 256KB，不在面板内预览')
    return { path: filePath, text: bytes.toString('utf8') }
  }

  /**
   * 按相对路径打开根目录内的文件流（做种分片用；越界路径一律拒绝）。
   * @param input - `rel`/`path` 定位文件；可选 `start` 与 `length` 只读一段（分片下载用）。
   */
  async openFileStream(input: Record<string, unknown>): Promise<{ path: string; size: number; total: number; start: number; stream: NodeJS.ReadableStream }> {
    const filePath = this.resolveLocalPath(input)
    const { createReadStream, statSync } = await import('node:fs')
    const total = statSync(filePath).size
    const rawStart = Number(input.start)
    const rawLength = Number(input.length)
    const start = Number.isInteger(rawStart) && rawStart > 0 ? Math.min(rawStart, total) : 0
    const length = Number.isInteger(rawLength) && rawLength > 0 ? Math.min(rawLength, total - start) : total - start
    return { path: filePath, size: length, total, start, stream: createReadStream(filePath, start || length < total ? { start, end: start + Math.max(0, length - 1) } : undefined) }
  }

  /** 绝对路径必须落在本地根目录内，防止借面板读写任意文件。 */
  private resolveLocalPath(input: Record<string, unknown>): string {
    const root = this.local.getRoot()
    if (!root) throw new Error('请先在「设置」里选择本地根文件夹')
    const direct = strOf(input.path)
    const rel = strOf(input.rel)
    const candidate = direct ? resolve(direct) : resolve(join(root, rel))
    const allowed = candidate === root || candidate.startsWith(root.endsWith(sep) ? root : root + sep)
    if (!allowed) throw new Error('该路径不在本地根文件夹内')
    return candidate
  }

  private async secretOf(provider: Exclude<CloudSource, 'platform'>): Promise<string> {
    return (await resolveCredentialRef(this.ctx, oscSecretRef(provider))) || ''
  }

  /** 组装一个来源的 S3 配置；缺项时说清缺哪一项。 */
  private async s3ConfigOf(provider: Exclude<CloudSource, 'platform'>): Promise<S3Config> {
    const fields = fieldsOf(this.cache.oss[provider])
    if (!fields.region) throw new Error('请先在「数字资产 → 设置」里填写 OSS 地域')
    if (!fields.bucket) throw new Error('请先在「数字资产 → 设置」里填写 OSS 存储桶')
    if (!fields.accessKeyId) throw new Error('请先在「数字资产 → 设置」里填写 AccessKeyId')
    const secretAccessKey = await this.secretOf(provider)
    if (!secretAccessKey) throw new Error('请先在「数字资产 → 设置」里填写 AccessKeySecret')
    return {
      provider,
      region: fields.region,
      endpoint: fields.endpoint || endpointFor(provider, fields.region),
      bucket: fields.bucket,
      prefix: fields.prefix,
      accessKeyId: fields.accessKeyId,
      secretAccessKey,
    }
  }
}
