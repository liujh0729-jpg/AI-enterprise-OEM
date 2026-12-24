/**
 * 能力模型依赖的本地状态检查与下载安装。
 *
 * - 模型元数据来自能力目录（模型 id、所需文件、目标目录与来源）；
 * - 目录模型逐个文件下载到本插件数据目录的 `models/store`；
 * - 下载支持断点续传，进度通过回调交给服务层轮询。
 */
import { mkdir, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { CAPABILITIES, type CapabilityModel, type CapabilityModelSource } from '../executor/catalog.js'
import { dataRoot } from './diagnose.js'
import { isRepoRoot, remoteDirectoryFileUrl, safeRelativePath } from './model-source.js'
import { resumableDownload } from './resumable-download.js'
import { recordDownload } from './model-store.js'

/** 一次模型下载的实时进度。 */
export interface ModelDownloadProgress {
  readonly modelId: string
  readonly name: string
  readonly phase: 'downloading' | 'done' | 'failed'
  readonly status: string
  readonly completed: number
  readonly total: number
  readonly percent: number | null
  readonly error?: string
  readonly startedAt?: string
  readonly updatedAt: string
}

/** 模型本地检查结果。 */
export interface ModelCheckState {
  readonly status: 'satisfied' | 'missing'
  readonly missing: boolean
  readonly path: string
  readonly missingFiles: readonly string[]
}

/** 在全部能力目录里按模型 id 查找依赖。 */
export function findCapabilityModel(modelId: string): CapabilityModel | undefined {
  for (const capability of CAPABILITIES) {
    const found = capability.models.find((model) => model.id === modelId)
    if (found) return found
  }
  return undefined
}

/** 模型安装根目录（`models/store`）。 */
export function modelStoreRoot(): string {
  return join(dataRoot(), 'models', 'store')
}

/** 模型目标目录；targetDir 只接受安全的相对路径。 */
export function modelTargetDir(model: CapabilityModel): string {
  const root = resolve(modelStoreRoot())
  const raw = model.targetDir?.trim() || model.id
  const safe = safeRelativePath(raw) ?? model.id.replace(/[^A-Za-z0-9._-]/g, '_')
  const dir = resolve(root, safe)
  if (dir !== root && !dir.startsWith(root + sep)) throw new Error(`模型目录越界：${raw}`)
  return dir
}

/** 模型需要检查/下载的相对文件列表。 */
function modelFiles(model: CapabilityModel): string[] {
  const required = (model.requiredFiles ?? [])
    .map((file) => safeRelativePath(file))
    .filter((file): file is string => file !== null)
  if (required.length > 0) return [...new Set(required)]
  const fileName = model.fileName?.trim() || model.id.split('/').pop() || model.id
  return [safeRelativePath(fileName) ?? fileName.replace(/[^A-Za-z0-9._-]/g, '_')]
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

/**
 * 检查一个模型依赖在本机是否已满足。
 * @param model - 模型依赖。
 * @returns 状态、路径与缺失文件。
 */
export async function checkCapabilityModel(model: CapabilityModel): Promise<ModelCheckState> {
  const dir = modelTargetDir(model)
  const files = modelFiles(model)
  const missingFiles: string[] = []
  for (const file of files) {
    if (!await isFile(join(dir, file))) missingFiles.push(file)
  }
  return {
    status: missingFiles.length === 0 ? 'satisfied' : 'missing',
    missing: missingFiles.length > 0,
    path: dir,
    missingFiles,
  }
}

/** 单个文件的下载地址：仓库根按 relative 拼接，直链原样返回。 */
function fileUrl(source: CapabilityModelSource, file: string): string {
  if (!isRepoRoot(source.url)) return source.url
  return remoteDirectoryFileUrl(source, file)
}

/**
 * 下载安装一个能力模型。
 * @param model - 模型依赖。
 * @param onProgress - 进度回调。
 * @param signal - 中止信号。
 */
export async function downloadCapabilityModel(
  model: CapabilityModel,
  onProgress?: (progress: ModelDownloadProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const sources = (model.sources ?? []).filter((source) => source.url.trim() !== '')
  if (sources.length === 0) throw new Error(`模型 ${model.name} 暂未配置下载源`)
  const files = modelFiles(model)
  const dir = modelTargetDir(model)
  await mkdir(dir, { recursive: true })

  const startedAt = new Date().toISOString()
  const report = (input: {
    status: string
    completed: number
    total: number
    percent: number | null
  }): void => {
    onProgress?.({
      modelId: model.id,
      name: model.name,
      phase: 'downloading',
      status: input.status,
      completed: input.completed,
      total: input.total,
      percent: input.percent,
      startedAt,
      updatedAt: new Date().toISOString(),
    })
  }
  const filesTotal = files.length
  const totalBytes = model.sizeBytes && Number.isFinite(model.sizeBytes) && model.sizeBytes > 0
    ? model.sizeBytes
    : 0
  let lastError: unknown

  for (const source of sources) {
    let completedBytes = 0
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index]
        if (file === undefined) continue
        const target = join(dir, file)
        if (await isFile(target)) {
          const size = await fileSize(target)
          completedBytes += size
          const base = filesTotal > 0 ? (index + 1) / filesTotal : 1
          const percent = totalBytes > 0
            ? Math.min(99, Math.floor((completedBytes / totalBytes) * 100))
            : Math.min(99, Math.floor(base * 100))
          report({
            status: `已安装 ${file}`,
            completed: completedBytes,
            total: totalBytes > 0 ? totalBytes : completedBytes,
            percent,
          })
          continue
        }
        await mkdir(dirname(target), { recursive: true })
        const partial = `${target}.part`
        const url = fileUrl(source, file)
        report({
          status: `正在下载 ${file}`,
          completed: completedBytes,
          total: totalBytes,
          percent: totalBytes > 0 ? Math.min(99, Math.floor((completedBytes / totalBytes) * 100)) : 0,
        })
        await resumableDownload({
          url,
          partial,
          target,
          ...(filesTotal === 1 && model.sizeBytes ? { expectedSize: model.sizeBytes } : {}),
          maxAttempts: 3,
          ...(signal ? { signal } : {}),
          onProgress: (progress) => {
            const within = progress.total && progress.total > 0
              ? Math.min(1, progress.downloaded / progress.total)
              : 0
            const fraction = filesTotal > 0 ? (index + within) / filesTotal : 1
            const percent = totalBytes > 0
              ? Math.min(99, Math.floor(((completedBytes + progress.downloaded) / totalBytes) * 100))
              : Math.min(99, Math.floor(fraction * 100))
            report({
              status: `正在下载 ${file}`,
              completed: completedBytes + progress.downloaded,
              total: totalBytes > 0 ? totalBytes : progress.downloaded,
              percent,
            })
          },
        })
        const size = await fileSize(target)
        completedBytes += size
      }
      const check = await checkCapabilityModel(model)
      if (check.missing) {
        throw new Error(`模型文件不完整：缺少 ${check.missingFiles.join('、')}`)
      }
      onProgress?.({
        modelId: model.id,
        name: model.name,
        phase: 'done',
        status: '安装完成',
        completed: completedBytes,
        total: totalBytes > 0 ? totalBytes : completedBytes,
        percent: 100,
        startedAt,
        updatedAt: new Date().toISOString(),
      })
      await recordDownload({
        modelId: model.id,
        name: model.name,
        status: 'succeeded',
        sourceUrl: source.url,
        targetPath: dir,
        error: null,
        createdAt: startedAt,
        updatedAt: new Date().toISOString(),
      }).catch(() => undefined)
      return
    } catch (error) {
      lastError = error
      if (signal?.aborted) break
      continue
    }
  }

  const message = lastError instanceof Error
    ? lastError.message
    : typeof lastError === 'string' && lastError
      ? lastError
      : '未知错误'
  onProgress?.({
    modelId: model.id,
    name: model.name,
    phase: 'failed',
    status: `安装失败：${message}`,
    completed: 0,
    total: totalBytes,
    percent: null,
    error: message,
    startedAt,
    updatedAt: new Date().toISOString(),
  })
  await recordDownload({
    modelId: model.id,
    name: model.name,
    status: 'failed',
    sourceUrl: sources[0]?.url ?? null,
    targetPath: null,
    error: message,
    createdAt: startedAt,
    updatedAt: new Date().toISOString(),
  }).catch(() => undefined)
  throw new Error(`模型 ${model.name} 下载失败：${message}`)
}
