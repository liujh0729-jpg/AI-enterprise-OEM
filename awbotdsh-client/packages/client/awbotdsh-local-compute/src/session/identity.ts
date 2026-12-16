/**
 * 设备身份：本机在共享算力网络里的稳定标识。
 *
 * 与参考实现同一思路：首次运行生成随机 install salt，machineCodeHash 由
 * 主机名、用户名、系统、架构与 salt 一起做 SHA-256；nodeId 与 nodeSecret 也是随机生成。
 * salt 持久化在数据目录（0600），因此同机重装后身份仍可恢复为同一设备。
 *
 * 本插件不需要 nodeSecret 之外的长期密钥：与平台通信一律使用 API Key，
 * nodeSecret 只作为设备会话的身份字段随请求上报。
 */
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { arch, cpus, hostname, platform, totalmem, userInfo } from 'node:os'
import { join } from 'node:path'
import { dataRoot } from '../runtime/diagnose.js'

/** 持久化的设备身份。 */
export interface DeviceIdentity {
  readonly nodeId: string
  readonly nodeSecret: string
  readonly machineCodeHash: string
  readonly installSalt: string
  readonly createdAt: string
}

/** 身份文件名。 */
const IDENTITY_FILE = 'device-identity.json'

/**
 * 计算 machineCodeHash。
 * @param installSalt - 本机安装盐值。
 * @returns 64 位十六进制摘要。
 */
export function computeMachineCodeHash(installSalt: string): string {
  const seed = [
    process.env.COMPUTERNAME ?? hostname(),
    hostname(),
    safeUsername(),
    platform(),
    arch(),
    installSalt,
  ].join('|')
  return createHash('sha256').update(seed).digest('hex')
}

/** 用户名读取失败时为空串，不让身份生成失败。 */
function safeUsername(): string {
  try {
    return userInfo().username
  } catch {
    return process.env.USERNAME ?? process.env.USER ?? ''
  }
}

/**
 * 读取或创建设备身份并落盘（0600）。
 * @returns 稳定的设备身份。
 */
export async function ensureDeviceIdentity(): Promise<DeviceIdentity> {
  const dir = dataRoot()
  const file = join(dir, IDENTITY_FILE)
  let text: string | null = null
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    // 首次运行：身份文件不存在（ENOENT），继续生成新身份。
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (text !== null) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (isValid(parsed)) return parsed
    } catch (error) {
      // 文件损坏（JSON 解析失败）：重新生成，旧身份作废。
      void error
    }
  }
  const installSalt = randomUUID()
  const identity: DeviceIdentity = {
    nodeId: randomUUID(),
    nodeSecret: `${randomUUID()}.${randomUUID()}`,
    machineCodeHash: computeMachineCodeHash(installSalt),
    installSalt,
    createdAt: new Date().toISOString(),
  }
  await mkdir(dir, { recursive: true })
  await writeFile(file, `${JSON.stringify(identity, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await chmod(file, 0o600).catch(() => undefined)
  return identity
}

function isValid(value: unknown): value is DeviceIdentity {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return ['nodeId', 'nodeSecret', 'machineCodeHash', 'installSalt'].every((key) => typeof row[key] === 'string' && (row[key] as string).trim() !== '')
}

/** 本机基础信息：随设备注册上报，不含用户凭据。 */
export interface BaseInfo {
  readonly hostname: string
  readonly platform: string
  readonly arch: string
  readonly cpus: number
  readonly memoryBytes: number
  readonly runtime: 'awbotdsh'
}

/**
 * 读取本机基础信息。
 * @returns 主机名、平台、架构、CPU 数与内存。
 */
export function baseInfo(): BaseInfo {
  return {
    hostname: hostname(),
    platform: platform(),
    arch: arch(),
    cpus: cpus().length,
    memoryBytes: Math.round(totalmem()),
    runtime: 'awbotdsh',
  }
}
