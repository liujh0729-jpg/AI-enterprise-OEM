import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** DSH 数据目录；与宿主其它插件保持同一约定。 */
export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** 环境级 P2P 配置目录：所有消耗 P2P 的插件共用这一份。 */
export function p2pEnvRoot(): string {
  return join(dshHome(), 'awbotdsh-p2p')
}

export function p2pEnvSettingsFile(): string {
  return join(p2pEnvRoot(), 'settings.json')
}

/**
 * 环境级 P2P 配置（L2 环境设置）。地址、端口、DHT 种子、磁盘配额等
 * 不随某个功能变化的能力都放这里，功能插件只读取、不再各自存一份。
 */
export interface P2PEnvSettings {
  /** 独立 awbotdsh-p2p 服务的控制面地址；空表示使用本机默认端口。 */
  controlUrl: string
  /** 与控制面通信的协议版本。 */
  protocol: string
  /**
   * DHT bootstrap 种子地址列表（任意已知节点即可）。
   * 默认为空：对端来自局域网发现、入站连接与本机 P2P 控制服务，
   * 不需要任何带域名的线上地址；用户可自行填入已知节点。
   */
  bootstrap: string[]
  /** 做种监听端口。 */
  peerPort: number
  /** 做种监听地址。 */
  peerBind: '0.0.0.0' | '127.0.0.1'
  /** 对外通告的端点；空表示自动。 */
  advertiseEndpoint: string
  /** 分片存储配额（字节）。 */
  diskBytes: number
  /** 把本机采集数据回流到共享网络。 */
  contributeBack: boolean
}

export const P2P_ENV_DEFAULTS = {
  controlUrl: 'http://127.0.0.1:47654',
  protocol: '2',
  bootstrap: [],
  peerPort: 47654,
  peerBind: '127.0.0.1',
  advertiseEndpoint: '',
  diskBytes: 2 * 1024 * 1024 * 1024,
  contributeBack: false,
} as const satisfies P2PEnvSettings

export function defaultP2PEnvSettings(): P2PEnvSettings {
  return {
    controlUrl: P2P_ENV_DEFAULTS.controlUrl,
    protocol: P2P_ENV_DEFAULTS.protocol,
    bootstrap: [...P2P_ENV_DEFAULTS.bootstrap],
    peerPort: P2P_ENV_DEFAULTS.peerPort,
    peerBind: P2P_ENV_DEFAULTS.peerBind,
    advertiseEndpoint: P2P_ENV_DEFAULTS.advertiseEndpoint,
    diskBytes: P2P_ENV_DEFAULTS.diskBytes,
    contributeBack: P2P_ENV_DEFAULTS.contributeBack,
  }
}

function httpUrl(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw || !/^https?:\/\//i.test(raw) || raw.includes('..')) return fallback
  return raw.replace(/\/+$/, '')
}

function bootstrapOf(value: unknown, fallback: string[]): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : fallback
  const seen = new Set<string>()
  for (const item of items) {
    const raw = typeof item === 'string' ? item.trim().replace(/\/+$/, '') : ''
    if (!raw || !/^https?:\/\//i.test(raw) || raw.includes('..')) continue
    seen.add(raw)
    if (seen.size >= 8) break
  }
  return seen.size ? [...seen] : [...fallback]
}

function intWithin(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

export function normalizeP2PEnvSettings(raw: unknown, base: P2PEnvSettings = defaultP2PEnvSettings()): P2PEnvSettings {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const pick = <K extends keyof P2PEnvSettings>(
    key: K,
    cast: (value: unknown, fallback: P2PEnvSettings[K]) => P2PEnvSettings[K],
  ): P2PEnvSettings[K] =>
    input[key] === undefined ? base[key] : cast(input[key], base[key])
  return {
    controlUrl: pick('controlUrl', (value, fallback) => httpUrl(value, fallback)),
    protocol: pick('protocol', (value, fallback) => {
      const raw = typeof value === 'string' ? value.trim() : ''
      return /^\d{1,4}$/.test(raw) ? raw : fallback
    }),
    bootstrap: pick('bootstrap', bootstrapOf),
    peerPort: pick('peerPort', (value, fallback) => intWithin(value, fallback, 1024, 65535)),
    peerBind: pick('peerBind', (value, fallback) => value === '127.0.0.1' || value === '0.0.0.0' ? value : fallback),
    advertiseEndpoint: pick('advertiseEndpoint', (value, fallback) => {
      const raw = typeof value === 'string' ? value.trim() : ''
      return !raw ? '' : httpUrl(raw, fallback)
    }),
    diskBytes: pick('diskBytes', (value, fallback) => intWithin(value, fallback, 128 * 1024 * 1024, 64 * 1024 * 1024 * 1024)),
    contributeBack: pick('contributeBack', value => value === true),
  }
}

export async function loadP2PEnvSettings(): Promise<P2PEnvSettings> {
  try {
    return normalizeP2PEnvSettings(JSON.parse(await readFile(p2pEnvSettingsFile(), 'utf8')))
  } catch {
    return defaultP2PEnvSettings()
  }
}

/** 原子写入，权限仅当前用户可读；这里不保存任何密钥。 */
export async function saveP2PEnvSettings(next: Partial<P2PEnvSettings>): Promise<P2PEnvSettings> {
  const clean = normalizeP2PEnvSettings({ ...await loadP2PEnvSettings(), ...next })
  await mkdir(dirname(p2pEnvSettingsFile()), { recursive: true })
  const temp = `${p2pEnvSettingsFile()}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temp, JSON.stringify(clean, null, 2) + '\n', { mode: 0o600 })
  try {
    await rename(temp, p2pEnvSettingsFile())
  } catch {
    await rm(p2pEnvSettingsFile(), { force: true })
    await rename(temp, p2pEnvSettingsFile())
  }
  return clean
}
