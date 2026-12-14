import { isIP } from 'node:net'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BIGDATA_DEFAULTS, DEFAULT_BOOTSTRAP, DEFAULT_ORIGIN_BASE, QUERY_LIMITS } from './constants.ts'
import { pluginRoot } from '../settings.ts'
import { readJsonFile, writeJsonFile } from '../shared/json-store.ts'

/** 环境级 P2P 配置（由底层插件 awbotdsh-api-link 的 ctx.p2pEnv 服务持有）。 */
export interface P2PEnvSettings {
  bootstrap: string[]
  peerPort: number
  peerBind: string
  advertiseEndpoint: string
  diskBytes: number
  contributeBack: boolean
}

type EnvCtx = { get?: (name: string) => unknown }

/**
 * 读取环境级配置：服务已挂载时以它为准（能力项的唯一真源）；
 * 未挂载时返回 null，调用方保留本插件文件里的值，不拿默认值覆盖。
 */
function readP2pEnv(ctx?: EnvCtx): P2PEnvSettings | null {
  const service = ctx?.get?.('p2pEnv') as { get?: () => P2PEnvSettings } | undefined
  try {
    const value = service?.get?.()
    if (value && Array.isArray(value.bootstrap)) return value
  } catch (error) {
    // 服务暂不可用：按未挂载处理
    void error
  }
  return null
}

/** 本地设置与（可能不存在的）环境级配置合成最终配置。 */
function withEnv(settings: BigdataSettings, env: P2PEnvSettings | null): BigdataSettings {
  return env ? overlayEnv(settings, env) : settings
}

/** 大数据域自成一套配置与目录，避免与热点/趋势既有链路互相影响。 */
export function bigdataRoot(): string {
  return join(pluginRoot(), 'bigdata')
}

/** 信任的母机发布者公钥列表（去重）：originPubkeys 加上兼容字段 originPubkey。 */
export function trustedPublishers(settings: { originPubkey: string; originPubkeys?: string[] }): string[] {
  return [...new Set([...(settings.originPubkeys ?? []), settings.originPubkey].filter(Boolean))]
}

export function bigdataSettingsFile(): string {
  return join(bigdataRoot(), 'settings.json')
}

export function stateDbFile(): string {
  return join(bigdataRoot(), 'state.db')
}

export function shardsDir(): string {
  return join(bigdataRoot(), 'shards')
}

export function deltasDir(): string {
  return join(bigdataRoot(), 'deltas')
}

export function manifestCacheFile(): string {
  return join(bigdataRoot(), 'manifest.json')
}

export function registryCacheFile(): string {
  return join(bigdataRoot(), 'registry.json')
}

export function bootstrapFile(): string {
  return join(bigdataRoot(), 'bootstrap.json')
}

function safePeerId(peerId: string): string {
  return peerId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'self'
}

/** Origin 下发的哨兵 overlay（文件层追溯），命名与协议一致。 */
export function overlayFile(peerId: string): string {
  return join(bigdataRoot(), `wm_${safePeerId(peerId)}.sqlite`)
}

/** 本机结果水印台账；与 Origin overlay 分开存放，避免互相覆盖。 */
export function watermarkLedgerFile(): string {
  return join(bigdataRoot(), 'watermark_ledger.sqlite')
}

export interface BigdataSettings {
  /** 入网开关：开启即承诺存储与运营义务；不提供"暂停做种"这类减责开关。 */
  enabled: boolean
  /** 旧字段：Origin 地址；它现在只是 Bootstrap 种子之一，保留以兼容已有配置。 */
  originBase: string
  /**
   * 第一个数据母机（发布者）的 Ed25519 公钥（base64 raw 32B），兼容旧配置。
   * 实际信任列表是 originPubkeys ∪ {originPubkey}；缺省即拒绝采信任何清单与分片。
   */
  originPubkey: string
  /** 多个数据母机的发布者公钥列表；每台母机的记录各自验签、各自保存。 */
  originPubkeys: string[]
  /** DHT Bootstrap 种子地址列表（任意已知节点即可；可为空）。 */
  bootstrap: string[]
  /** 局域网自动发现（UDP 广播自签宣告）；无种子时这是唯一的自动入网方式。 */
  lanDiscovery: boolean
  /** 局域网发现广播端口，0 表示默认 47660。 */
  lanDiscoveryPort: number
  peerPort: number
  peerBind: string
  advertiseEndpoint: string
  diskBytes: number
  pieceConcurrency: number
  queryConcurrency: number
  queryQps: number
  uploadBytesPerSec: number
  heartbeatMs: number
  initialShards: number
  queryLimit: number
  /** 把本机采集数据回流到共享网络，默认关；开启时面板明示换取全量查询权限。 */
  contributeBack: boolean
}

export function defaultBigdataSettings(): BigdataSettings {
  return {
    enabled: false,
    originBase: DEFAULT_ORIGIN_BASE,
    originPubkey: '',
    originPubkeys: [],
    bootstrap: [...DEFAULT_BOOTSTRAP],
    lanDiscovery: true,
    lanDiscoveryPort: 0,
    peerPort: BIGDATA_DEFAULTS.peerPort,
    // 默认只监听回环：对外提供服务必须由用户显式改成 0.0.0.0 或具体网卡地址
    peerBind: '127.0.0.1',
    advertiseEndpoint: '',
    diskBytes: BIGDATA_DEFAULTS.diskBytes,
    pieceConcurrency: BIGDATA_DEFAULTS.pieceConcurrency,
    queryConcurrency: BIGDATA_DEFAULTS.queryConcurrency,
    queryQps: BIGDATA_DEFAULTS.queryQps,
    uploadBytesPerSec: BIGDATA_DEFAULTS.uploadBytesPerSec,
    heartbeatMs: BIGDATA_DEFAULTS.heartbeatMs,
    initialShards: BIGDATA_DEFAULTS.initialShards,
    queryLimit: QUERY_LIMITS.default,
    contributeBack: false,
  }
}

function intWithin(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

function urlOf(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return fallback
  if (!/^https?:\/\//i.test(raw) || raw.includes('..')) return fallback
  return raw.replace(/\/+$/, '')
}

/** 旧版把平台对外域名误存成母机地址；母机是网络节点，不接受域名，按未配置处理。 */
const LEGACY_ORIGIN_HOSTS = new Set(['api.aiworkin.com', 'www.aiworkin.com', 'api.aipdd.work', 'www.aipdd.work'])

function originOf(value: unknown, fallback: string): string {
  const url = urlOf(value, fallback)
  if (!url) return ''
  try {
    return LEGACY_ORIGIN_HOSTS.has(new URL(url).hostname.toLowerCase()) ? '' : url
  } catch {
    return ''
  }
}

/** Bootstrap 种子：接受逗号/空白分隔的 http(s) 地址，去重限长；空或全非法时回落默认。 */
function bootstrapOf(value: unknown, fallback: string[]): string[] {
  const items = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,]+/)
      : fallback
  const seen = new Set<string>()
  for (const item of items) {
    const raw = typeof item === 'string' ? item.trim().replace(/\/+$/, '') : ''
    if (!raw || !/^https?:\/\//i.test(raw) || raw.includes('..')) continue
    seen.add(raw)
    if (seen.size >= 8) break
  }
  return seen.size ? [...seen] : [...fallback]
}

/** Origin 公钥只接受 base64（标准或 base64url），长度必须落在 Ed25519 raw key。 */
function pubkeyOf(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().replace(/-/g, '+').replace(/_/g, '/') : ''
  if (!raw) return ''
  const padded = raw.padEnd(Math.ceil(raw.length / 4) * 4, '=')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(padded)) return ''
  return Buffer.from(padded, 'base64').length === 32 ? padded : ''
}

export function normalizeBigdataSettings(
  raw: unknown,
  base: BigdataSettings = defaultBigdataSettings(),
): BigdataSettings {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  /** 未提供的键沿用当前值；提供但非法的值由 cast 自行回落到该键的旧值。 */
  const pick = <K extends keyof BigdataSettings>(
    key: K,
    cast: (value: unknown, fallback: BigdataSettings[K]) => BigdataSettings[K],
  ): BigdataSettings[K] =>
    input[key] === undefined ? cast(base[key], base[key]) : cast(input[key], base[key])
  return {
    enabled: pick('enabled', value => value === true),
    originBase: pick('originBase', value => originOf(value, DEFAULT_ORIGIN_BASE)),
    originPubkey: pick('originPubkey', value => pubkeyOf(value)),
    originPubkeys: pick('originPubkeys', (value) => {
      const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : []
      return [...new Set(items.map(item => pubkeyOf(item)).filter(Boolean))].slice(0, 16)
    }),
    lanDiscovery: pick('lanDiscovery', value => value === true),
    lanDiscoveryPort: pick('lanDiscoveryPort', (value) => {
      const parsed = Math.floor(Number(value))
      return Number.isFinite(parsed) && parsed > 0 ? Math.min(65535, Math.max(1024, parsed)) : 0
    }),
    bootstrap: pick('bootstrap', (value, fallback) => bootstrapOf(value, fallback)),
    peerPort: pick('peerPort', value => intWithin(value, BIGDATA_DEFAULTS.peerPort, 1024, 65535)),
    peerBind: pick('peerBind', (value) => {
      // 双栈：任意合法 IPv4/IPv6 字面量（0.0.0.0、::、127.0.0.1、::1 或本机具体地址）都可绑定
      const candidate = typeof value === 'string' ? value.trim().replace(/^\[|\]$/g, '') : ''
      const family = isIP(candidate)
      // 非法或缺失时回落到回环，而不是对外开放地址：监听面默认不许暴露
      return family === 4 || family === 6 ? candidate : '127.0.0.1'
    }),
    advertiseEndpoint: pick('advertiseEndpoint', (value) => {
      const candidate = typeof value === 'string' ? value.trim() : ''
      return /^https?:\/\//i.test(candidate) && !candidate.includes('..') ? candidate.replace(/\/+$/, '') : ''
    }),
    diskBytes: pick('diskBytes', value => intWithin(value, BIGDATA_DEFAULTS.diskBytes, 128 * 1024 * 1024, 64 * 1024 * 1024 * 1024)),
    pieceConcurrency: pick('pieceConcurrency', value => intWithin(value, BIGDATA_DEFAULTS.pieceConcurrency, 1, BIGDATA_DEFAULTS.pieceConcurrencyLimit)),
    queryConcurrency: pick('queryConcurrency', value => intWithin(value, BIGDATA_DEFAULTS.queryConcurrency, 1, 16)),
    queryQps: pick('queryQps', value => intWithin(value, BIGDATA_DEFAULTS.queryQps, 1, 60)),
    uploadBytesPerSec: pick('uploadBytesPerSec', value => intWithin(value, BIGDATA_DEFAULTS.uploadBytesPerSec, 32 * 1024, 16 * 1024 * 1024)),
    heartbeatMs: pick('heartbeatMs', value => intWithin(value, BIGDATA_DEFAULTS.heartbeatMs, 30_000, 900_000)),
    initialShards: pick('initialShards', value => intWithin(value, BIGDATA_DEFAULTS.initialShards, 1, BIGDATA_DEFAULTS.initialShardsMax)),
    queryLimit: pick('queryLimit', value => intWithin(value, QUERY_LIMITS.default, QUERY_LIMITS.min, QUERY_LIMITS.max)),
    contributeBack: pick('contributeBack', value => value === true),
  }
}

export async function loadBigdataSettings(ctx?: EnvCtx): Promise<BigdataSettings> {
  const env = readP2pEnv(ctx)
  const raw = await readJsonFile(bigdataSettingsFile())
  // 首次运行或文件损坏：以环境级共享配置为默认，不阻断插件启动
  return withEnv(raw === null ? defaultBigdataSettings() : normalizeBigdataSettings(raw), env)
}

/** 环境级 P2P 配置是这些能力项的唯一真源；本插件旧字段只作迁移来源。 */
function overlayEnv(settings: BigdataSettings, env: P2PEnvSettings): BigdataSettings {
  return {
    ...settings,
    bootstrap: [...env.bootstrap],
    peerPort: env.peerPort,
    peerBind: env.peerBind,
    advertiseEndpoint: env.advertiseEndpoint,
    diskBytes: env.diskBytes,
    contributeBack: env.contributeBack,
  }
}

/**
 * 原子写入，权限仅当前用户可读；配置里不会出现任何密钥。
 * 能力项（端口、绑定、种子等）交给 ctx.p2pEnv 统一保存；未挂载服务时只写本插件文件。
 */
export async function saveBigdataSettings(next: Partial<BigdataSettings>, ctx?: EnvCtx): Promise<BigdataSettings> {
  const service = ctx?.get?.('p2pEnv') as { update?: (patch: Partial<P2PEnvSettings>) => Promise<unknown> } | undefined
  const envPatch: Partial<P2PEnvSettings> = {}
  if (next.bootstrap !== undefined) envPatch.bootstrap = next.bootstrap
  if (next.peerPort !== undefined) envPatch.peerPort = next.peerPort
  if (next.peerBind !== undefined) envPatch.peerBind = next.peerBind
  if (next.advertiseEndpoint !== undefined) envPatch.advertiseEndpoint = next.advertiseEndpoint
  if (next.diskBytes !== undefined) envPatch.diskBytes = next.diskBytes
  if (next.contributeBack !== undefined) envPatch.contributeBack = next.contributeBack
  if (Object.keys(envPatch).length && service?.update) {
    await service.update(envPatch)
    // 能力项（端口、绑定、种子等）交给服务持有：本地文件不再重复保存，读回时由 overlayEnv 覆盖
    if (envPatch.bootstrap !== undefined) delete next.bootstrap
    if (envPatch.peerPort !== undefined) delete next.peerPort
    if (envPatch.peerBind !== undefined) delete next.peerBind
    if (envPatch.advertiseEndpoint !== undefined) delete next.advertiseEndpoint
    if (envPatch.diskBytes !== undefined) delete next.diskBytes
    if (envPatch.contributeBack !== undefined) delete next.contributeBack
  }
  const local = normalizeBigdataSettings({ ...await loadLocalBigdataSettings(), ...next })
  await mkdir(dirname(bigdataSettingsFile()), { recursive: true })
  await writeJsonFile(bigdataSettingsFile(), local)
  return withEnv(local, readP2pEnv(ctx))
}

/** 仅读本插件自己的文件（不含环境覆盖），供合并写入时使用。 */
async function loadLocalBigdataSettings(): Promise<BigdataSettings> {
  const raw = await readJsonFile(bigdataSettingsFile())
  return raw === null ? defaultBigdataSettings() : normalizeBigdataSettings(raw)
}
