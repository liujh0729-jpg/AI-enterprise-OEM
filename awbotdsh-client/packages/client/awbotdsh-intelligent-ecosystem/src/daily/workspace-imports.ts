/**
 * 工作区文件 → AI 文档的来源登记：同一个会话工作区文件重复打开时复用已导入的 Word / PPT / Excel 文档，
 * 而不是每次都新建一份。
 *
 * 数据文件：`$DSH_HOME/awbotdsh-ecosystem/workspace-imports.json`
 * `{ version: 1, items: [{ sourcePath, kind, docId, digest, updatedAt }] }`
 * - `sourcePath` 为规范化后的绝对路径（Windows 下小写、统一 `/`），同一文件不同写法命中同一条记录；
 * - `digest` 为导入时文件内容的 sha256，内容变化时调用方用原 docId 重新导入并更新 digest；
 * - 记录对应的文档被删除后，查找时自动清掉这条记录并返回 null。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/workspace-imports
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { pluginRoot } from '../settings.ts'
import { isMissingOrInvalidJson, writeJsonFile } from '../shared/json-store.ts'

/** 导入目标类型：与创作文档三分法一致。 */
export type WorkspaceImportKind = 'word' | 'excel' | 'ppt'

/** 一条来源登记。 */
export interface WorkspaceImportEntry {
  /** 规范化后的源文件绝对路径。 */
  sourcePath: string
  /** 导入目标类型。 */
  kind: WorkspaceImportKind
  /** 导入得到的 AI 文档 id。 */
  docId: number
  /** 导入时文件内容的 sha256（十六进制）。 */
  digest: string
  /** 最后一次导入或更新的时间（ISO 字符串）。 */
  updatedAt: string
}

interface WorkspaceImportDatabase {
  version: 1
  items: WorkspaceImportEntry[]
}

/** 来源登记的最大条目数；超出时丢弃最旧的记录。 */
export const MAX_WORKSPACE_IMPORTS = 500

/** 来源登记文件路径。 */
export function workspaceImportsFile(): string {
  return join(pluginRoot(), 'workspace-imports.json')
}

/**
 * 规范化来源路径，用作登记键：只接受绝对路径（统一 `/` 分隔符、Windows 下转小写），
 * 避免相对路径按 process.cwd() 解析成错误的键。
 * @param raw - 原始路径字符串。
 * @returns 规范化后的路径；输入为空或不是绝对路径时返回空字符串。
 */
export function normalizeSourcePath(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (!isAbsolute(trimmed)) return ''
  const absolute = resolve(trimmed).replace(/\\/g, '/')
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

/**
 * 计算文件内容的 sha256 摘要。
 * @param bytes - 文件字节。
 * @returns 十六进制摘要。
 */
export function digestOfBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function normalizeEntry(raw: unknown): WorkspaceImportEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const sourcePath = normalizeSourcePath(row.sourcePath)
  const kind = row.kind === 'word' || row.kind === 'excel' || row.kind === 'ppt' ? row.kind : null
  const docId = Math.floor(Number(row.docId) || 0)
  const digest = typeof row.digest === 'string' ? row.digest.trim() : ''
  if (!sourcePath || !kind || docId <= 0) return null
  const updatedAt = typeof row.updatedAt === 'string' ? row.updatedAt : ''
  return { sourcePath, kind, docId, digest, updatedAt }
}

async function loadDatabase(): Promise<WorkspaceImportDatabase> {
  let raw: unknown = null
  const file = workspaceImportsFile()
  try {
    raw = JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch (error) {
    // 文件缺失或不是 JSON 时按空库处理；权限、占用等其它读失败必须上抛，避免覆盖已有登记。
    if (!isMissingOrInvalidJson(error)) throw error
  }
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const items = Array.isArray(input.items)
    ? input.items.map(normalizeEntry).filter((item): item is WorkspaceImportEntry => Boolean(item))
    : []
  return { version: 1, items }
}

const writeQueues = new Map<string, Promise<void>>()

function serializeWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(key) ?? Promise.resolve()
  const run = previous.then(work, work)
  const tail = run.then(() => undefined, () => undefined)
  writeQueues.set(key, tail)
  void tail.then(() => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key)
  })
  return run
}

/** 同一 (类型, 来源路径) 只保留一条记录；写入按文件串行，避免并发丢失。 */
function upsertItem(db: WorkspaceImportDatabase, entry: WorkspaceImportEntry): WorkspaceImportDatabase {
  const items = db.items.filter(item => !(item.kind === entry.kind && item.sourcePath === entry.sourcePath))
  items.push(entry)
  while (items.length > MAX_WORKSPACE_IMPORTS) items.shift()
  return { version: 1, items }
}

/**
 * 查找一个来源文件对应的 AI 文档。
 * @param kind - 目标类型（word / excel / ppt）。
 * @param sourcePath - 源文件路径（任意写法，内部会规范化）。
 * @returns 命中的登记，未命中返回 null。
 */
export async function findWorkspaceImport(kind: WorkspaceImportKind, sourcePath: unknown): Promise<WorkspaceImportEntry | null> {
  const key = normalizeSourcePath(sourcePath)
  if (!key) return null
  const db = await loadDatabase()
  return db.items.find(item => item.kind === kind && item.sourcePath === key) ?? null
}

/**
 * 记录（或更新）一个来源文件与 AI 文档的对应关系。
 * @param kind - 目标类型。
 * @param sourcePath - 源文件路径。
 * @param docId - AI 文档 id。
 * @param digest - 文件内容 sha256。
 * @returns 写入的登记。
 */
export async function recordWorkspaceImport(
  kind: WorkspaceImportKind, sourcePath: unknown, docId: number, digest: string,
): Promise<WorkspaceImportEntry> {
  const key = normalizeSourcePath(sourcePath)
  if (!key) throw new Error('来源文件路径不能为空')
  if (!Number.isFinite(docId) || docId <= 0) throw new Error('AI 文档 id 无效')
  const id = Math.floor(docId)
  const entry: WorkspaceImportEntry = {
    sourcePath: key, kind, docId: id, digest: typeof digest === 'string' ? digest : '',
    updatedAt: new Date().toISOString(),
  }
  const file = workspaceImportsFile()
  return serializeWrite(file, async () => {
    const db = await loadDatabase()
    await writeJsonFile(file, upsertItem(db, entry))
    return entry
  })
}

/**
 * 删除一个来源文件的登记（文档被删除或不再可用时）。
 * @param kind - 目标类型。
 * @param sourcePath - 源文件路径。
 */
export async function removeWorkspaceImport(kind: WorkspaceImportKind, sourcePath: unknown): Promise<void> {
  const key = normalizeSourcePath(sourcePath)
  if (!key) return
  const file = workspaceImportsFile()
  await serializeWrite(file, async () => {
    const db = await loadDatabase()
    const items = db.items.filter(item => !(item.kind === kind && item.sourcePath === key))
    if (items.length === db.items.length) return
    await writeJsonFile(file, { version: 1, items })
  })
}
