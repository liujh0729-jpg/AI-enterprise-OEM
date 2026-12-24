/**
 * 模型资产登记与下载记录：移植自 AIPDD `model_asset/store.rs` 的使用方式
 * （由 `download.rs` 的 upsert_and_write_asset / record_download 可见）。
 *
 * - 资产表与下载记录表各一个 JSON 文件，写入用「临时文件 + rename」原子替换；
 * - 同一 model_id 只保留一条资产、一条下载记录（最新覆盖）；
 * - 记录最多保留 N 条下载历史，避免文件无限增长。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dataRoot } from './diagnose.js'

/** 已登记模型资产。 */
export interface ModelAssetRecord {
  readonly modelId: string
  readonly name: string
  readonly path: string
  readonly sizeBytes: number
  readonly sha256: string
  readonly updatedAt: string
}

/** 一次下载记录。 */
export interface ModelDownloadRecord {
  readonly modelId: string
  readonly name: string
  readonly status: 'succeeded' | 'failed'
  readonly sourceUrl: string | null
  readonly targetPath: string | null
  readonly error: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

/** 下载历史最多保留的条数。 */
const MAX_DOWNLOAD_RECORDS = 200

/** 资产表路径。 */
export function assetStoreFile(): string {
  return join(dataRoot(), 'models', 'assets.json')
}

/** 下载记录路径。 */
export function downloadRecordFile(): string {
  return join(dataRoot(), 'models', 'downloads.json')
}

/** 原子写 JSON：同目录临时文件后 rename。 */
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temp, file)
}

/** 读 JSON 数组；文件缺失或损坏时返回空数组。 */
async function readArray<T>(file: string): Promise<T[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    return Array.isArray(parsed) ? parsed as T[] : []
  } catch {
    return []
  }
}

/**
 * 写入或更新一条资产（按 modelId 覆盖）。
 * @param asset - 资产记录。
 */
export async function upsertAsset(asset: ModelAssetRecord): Promise<void> {
  const rows = await readArray<ModelAssetRecord>(assetStoreFile())
  const next = rows.filter((row) => row.modelId !== asset.modelId)
  next.push(asset)
  await writeJsonAtomic(assetStoreFile(), next)
}

/**
 * 列出全部资产。
 * @returns 资产记录。
 */
export function listAssets(): Promise<ModelAssetRecord[]> {
  return readArray<ModelAssetRecord>(assetStoreFile())
}

/**
 * 追加一条下载记录（按 modelId 覆盖，保留最近 N 条）。
 * @param record - 下载记录。
 */
export async function recordDownload(record: ModelDownloadRecord): Promise<void> {
  const rows = await readArray<ModelDownloadRecord>(downloadRecordFile())
  const next = rows.filter((row) => row.modelId !== record.modelId)
  next.push(record)
  await writeJsonAtomic(downloadRecordFile(), next.slice(-MAX_DOWNLOAD_RECORDS))
}

/**
 * 列出下载记录（最新在后）。
 * @returns 下载记录。
 */
export function listDownloads(): Promise<ModelDownloadRecord[]> {
  return readArray<ModelDownloadRecord>(downloadRecordFile())
}
