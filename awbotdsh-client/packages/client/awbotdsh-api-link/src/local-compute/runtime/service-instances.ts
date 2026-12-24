/**
 * 本地服务实例台账：移植自 AIPDD 本地服务的不变量（由源码分析确认）。
 *
 * - `instances.json` 是唯一真源：所有写入走「读 → 改 → 值比较 → 原子替换」；
 * - 状态回写使用比较交换（expected 相等才覆盖），健康探测结果不得覆盖更新的状态；
 * - 同一个 instanceId 的 start/stop/restart 串行，不同实例并行；
 * - 持久化的 `running` 只是提示，使用前必须重新探测（cached_health 一律视为未检查）。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dataRoot } from './diagnose.js'

/** 实例持久化状态。 */
export interface ServiceInstanceRecord {
  readonly instanceId: string
  readonly serviceId: string
  readonly port: number | null
  /** 上次健康检查通过的端口：下次启动优先复用。 */
  readonly lastHealthyPort: number | null
  /** 上次观测到的状态；只是提示，不是真值。 */
  readonly status: 'missing' | 'stopped' | 'running' | 'error'
  readonly lastError: string
  readonly generation: number
  readonly updatedAt: string
}

/** 实例台账文件。 */
export function instancesFile(): string {
  return join(dataRoot(), 'services', 'instances.json')
}

/** 原子写：临时文件 + rename。 */
async function writeAtomic(file: string, rows: ServiceInstanceRecord[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  await writeFile(temp, `${JSON.stringify(rows, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temp, file)
}

/** 读台账；缺失或损坏时为空。 */
export async function readInstances(): Promise<ServiceInstanceRecord[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(instancesFile(), 'utf8'))
    return Array.isArray(parsed) ? parsed as ServiceInstanceRecord[] : []
  } catch {
    return []
  }
}

/** 台账操作串行队列：所有读改写都在队列里执行。 */
let queue: Promise<unknown> = Promise.resolve()

/**
 * 在一个串行事务里修改台账：读最新内容 → 修改 → 原子写回。
 * @param mutate - 接收当前行，返回新行。
 * @returns 写回后的全部行。
 */
export function withInstances<T>(mutate: (rows: ServiceInstanceRecord[]) => { rows: ServiceInstanceRecord[]; result: T }): Promise<T> {
  const next = queue.catch(() => undefined).then(async () => {
    const current = await readInstances()
    const { rows, result } = mutate(current)
    await writeAtomic(instancesFile(), rows)
    return result
  })
  queue = next
  return next
}

/**
 * 比较交换更新：只有当前记录与 `expected` 完全一致才写入。
 * @param expected - 调用方读到的旧值。
 * @param patch - 新值。
 * @returns 是否写入成功。
 */
export function compareAndSwap(expected: ServiceInstanceRecord, patch: ServiceInstanceRecord): Promise<boolean> {
  return withInstances((rows) => {
    const index = rows.findIndex((row) => row.instanceId === expected.instanceId)
    if (index < 0 || JSON.stringify(rows[index]) !== JSON.stringify(expected)) return { rows, result: false }
    const next = [...rows]
    next[index] = patch
    return { rows: next, result: true }
  })
}

/** 每个实例的运行锁：同实例串行，不同实例并行。 */
const instanceLocks = new Map<string, Promise<unknown>>()

/**
 * 在实例锁内运行一个操作。
 * @param instanceId - 实例 id。
 * @param work - 操作本体。
 * @returns 操作结果。
 */
export function withInstanceLock<T>(instanceId: string, work: () => Promise<T>): Promise<T> {
  const previous = instanceLocks.get(instanceId) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(work)
  instanceLocks.set(instanceId, next)
  void next.finally(() => {
    // 没有等待者时回收锁，避免注册表无限增长。
    if (instanceLocks.get(instanceId) === next) instanceLocks.delete(instanceId)
  }).catch(() => undefined)
  return next
}
