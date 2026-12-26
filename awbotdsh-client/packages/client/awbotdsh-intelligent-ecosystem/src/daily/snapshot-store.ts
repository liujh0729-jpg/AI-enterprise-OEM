/**
 * 文档快照的共享存储：PDF / 思维导图 / 流程图 / 原型都用同一套「目录 + 正文文件 + labels.json」结构，
 * 供产物历史回退使用。快照目录最多保留 {@link MAX_SNAPSHOTS} 份，最旧的自动清理。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/snapshot-store
 */
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonFile } from '../shared/json-store.ts'

/** 每个文档最多保留的快照份数。 */
export const MAX_SNAPSHOTS = 10

/** labels.json 的键：快照 id → 快照说明（如「修改前自动备份」「回退前自动备份」）。 */
const LABELS_FILE = 'labels.json'

export interface SnapshotEntry {
  id: string
  label: string
  at: string
  bytes: number
}

/** 合法快照 id：只允许字母、数字、下划线与连字符（防止路径穿越），且不能是保留名 `labels`。 */
export function cleanSnapshotId (raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : ''
  if (!text || !/^[a-zA-Z0-9_-]+$/.test(text) || text === 'labels') return ''
  return text
}

async function readLabels (dir: string): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, LABELS_FILE), 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>
    }
  } catch { /* 没有 labels.json 或损坏时按无标签处理。 */ }
  return {}
}

async function writeLabels (dir: string, labels: Record<string, string>): Promise<void> {
  await writeJsonFile(join(dir, LABELS_FILE), labels)
}

/** 同一快照目录的写入串行队列：并发保存不会丢失 labels 或互相裁剪。 */
const snapshotQueues = new Map<string, Promise<void>>()

function serializeSnapshotWrite<T> (dir: string, work: () => Promise<T>): Promise<T> {
  const previous = snapshotQueues.get(dir) ?? Promise.resolve()
  const run = previous.then(work, work)
  const tail = run.then(() => undefined, () => undefined)
  snapshotQueues.set(dir, tail)
  void tail.then(() => {
    if (snapshotQueues.get(dir) === tail) snapshotQueues.delete(dir)
  })
  return run
}

/**
 * 保存一份快照。
 * @param dir - 该文档的快照目录。
 * @param extension - 快照文件扩展名（含点，如 `.pdf` / `.json`）。
 * @param bytes - 快照内容。
 * @param label - 快照说明；缺省时按时间生成。
 * @returns 快照条目。
 */
export function saveSnapshot (dir: string, extension: string, bytes: Uint8Array | string, label = ''): Promise<SnapshotEntry> {
  return serializeSnapshotWrite(dir, async () => {
    await mkdir(dir, { recursive: true })
    const at = new Date().toISOString()
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    await writeFile(join(dir, `${id}${extension}`), bytes)
    const labels = await readLabels(dir)
    labels[id] = label || `快照 ${at}`
    // 最多保留 MAX_SNAPSHOTS 份：按文件名（时间前缀）排序删最旧的。
    const names = (await readdir(dir)).filter(name => name.endsWith(extension) && name !== LABELS_FILE).sort()
    const kept: Record<string, string> = {}
    for (const stale of names.slice(0, Math.max(0, names.length - MAX_SNAPSHOTS))) {
      await rm(join(dir, stale), { force: true })
    }
    for (const name of names.slice(Math.max(0, names.length - MAX_SNAPSHOTS))) {
      const key = name.slice(0, -extension.length)
      if (labels[key]) kept[key] = labels[key]
    }
    await writeLabels(dir, kept)
    return { id, label: kept[id] ?? `快照 ${at}`, at, bytes: typeof bytes === 'string' ? Buffer.byteLength(bytes, 'utf8') : bytes.length }
  })
}

/** 列出某个文档的全部快照（最新在前）。 */
export async function listSnapshots (dir: string, extension: string): Promise<SnapshotEntry[]> {
  let names: string[] = []
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const labels = await readLabels(dir)
  const items: SnapshotEntry[] = []
  for (const name of names) {
    if (!name.endsWith(extension) || name === LABELS_FILE) continue
    const info = await stat(join(dir, name)).catch(() => null)
    if (!info?.isFile()) continue
    const id = name.slice(0, -extension.length)
    const at = info.mtime.toISOString()
    items.push({ id, label: labels[id] || `快照 ${at}`, at, bytes: info.size })
  }
  items.sort((a, b) => b.at.localeCompare(a.at))
  return items.slice(0, MAX_SNAPSHOTS)
}

/** 读取指定快照的内容；id 非法或快照不存在时返回 null。 */
export async function readSnapshot (dir: string, extension: string, snapshotId: unknown): Promise<Buffer | null> {
  const clean = cleanSnapshotId(snapshotId)
  if (!clean) return null
  try {
    return await readFile(join(dir, `${clean}${extension}`))
  } catch {
    return null
  }
}

/** 校验 JSON 快照内容是一个对象文档（防止把 labels.json 之类的非文档内容写回项目）。 */
export function parseSnapshotDocument (bytes: Buffer, label: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Error(`${label} 的快照内容不是合法 JSON，已拒绝恢复`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} 的快照内容不是对象文档，已拒绝恢复`)
  }
  return parsed as Record<string, unknown>
}
