/**
 * Docker 运行时（可选）：在装了 Docker 的机器上查看镜像与容器、启停容器。
 *
 * - 只用 `docker` CLI 的只读查询与 start/stop，不删镜像、不删卷。
 * - 容器/镜像标识是外部输入，按字符白名单校验后才进入命令参数。
 * - Docker 未安装时如实返回 `available: false`，界面不显示假数据。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** 容器或镜像的一行。 */
export interface DockerRow {
  readonly id: string
  readonly name: string
  readonly status: string
}

/** Docker 环境概况。 */
export interface DockerInfo {
  readonly available: boolean
  readonly version?: string
  readonly reason?: string
}

/** 标识白名单：容器名或短 id。 */
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/

async function docker(args: string[], timeout = 10_000): Promise<string> {
  const { stdout } = await exec('docker', args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
  return stdout
}

/**
 * 查询 Docker 是否可用。
 * @returns 可用时带版本号；不可用时带原因。
 */
export async function dockerInfo(): Promise<DockerInfo> {
  try {
    const version = (await docker(['version', '--format', '{{.Server.Version}}'])).trim()
    return version ? { available: true, version } : { available: true }
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message.slice(0, 200) : String(error) }
  }
}

/**
 * 列出容器（含已停止）。
 * @returns 容器行；Docker 不可用时抛错。
 */
export async function listContainers(): Promise<DockerRow[]> {
  const text = await docker(['ps', '-a', '--format', '{{.ID}}\t{{.Names}}\t{{.Status}}'])
  return text.split('\n').filter(Boolean).flatMap((line): DockerRow[] => {
    const [id, name, status] = line.split('\t')
    return id && name ? [{ id, name, status: status ?? '' }] : []
  })
}

/**
 * 列出镜像。
 * @returns 镜像行；Docker 不可用时抛错。
 */
export async function listImages(): Promise<DockerRow[]> {
  const text = await docker(['images', '--format', '{{.ID}}\t{{.Repository}}:{{.Tag}}\t{{.Size}}'])
  return text.split('\n').filter(Boolean).flatMap((line): DockerRow[] => {
    const [id, name, status] = line.split('\t')
    return id && name ? [{ id, name, status: status ?? '' }] : []
  })
}

/**
 * 启动或停止一个容器。
 * @param id - 容器名或短 id。
 * @param action - start 或 stop。
 * @returns 命令输出。
 */
export async function controlContainer(id: string, action: 'start' | 'stop'): Promise<string> {
  if (!ID.test(id)) throw new Error('容器标识不合法')
  return (await docker([action, id], 60_000)).trim()
}
