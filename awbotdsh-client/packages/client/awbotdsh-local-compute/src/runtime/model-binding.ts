/**
 * 模型依赖校验与目标目录解析：移植自 AIPDD `model_asset/binding.rs` / `util.rs`
 * 的核心判定（由源码分析确认的规则）。
 *
 * - 哈希比较先去 `sha256:` 前缀并忽略大小写；
 * - 单文件依赖：存在 + 大小相等 + 摘要相等；
 * - 目录依赖：文件数、requiredFiles（非通配）、verificationFiles 逐项校验；
 * - 目标目录按模型类型映射到 ComfyUI 的标准子目录。
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { safeRelativePath } from './model-source.js'

/** 规范化摘要：去掉 `sha256:` 前缀并转小写。 */
export function normalizeSha(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/^sha256:/i, '').toLowerCase()
}

/** 依赖声明（只含校验相关字段）。 */
export interface ModelDependencyCheck {
  readonly modelId: string
  readonly sizeBytes?: number | null
  readonly sha256?: string | null
  /** 期望的文件数（目录依赖）。 */
  readonly expectedFileCount?: number | null
  /** 必须存在的相对文件（目录依赖）。 */
  readonly requiredFiles?: readonly string[]
  /** 需要逐一校验大小与摘要的文件（目录依赖）。 */
  readonly verificationFiles?: ReadonlyArray<{ path: string; sizeBytes?: number | null; sha256?: string | null }>
}

/** 校验状态，对应参考实现的四种结果。 */
export type DependencyStatus = 'satisfied' | 'present_unverified' | 'invalid' | 'missing'

/** 校验结果：状态 + 缺失原因码。 */
export interface DependencyCheckResult {
  readonly status: DependencyStatus
  readonly reason: 'asset_missing' | 'model_missing' | 'runtime_binding_missing' | 'runtime_hash_mismatch' | 'model_invalid' | 'identity_unverified' | ''
}

/** 流式计算文件 SHA-256（1 MiB 缓冲，与参考实现一致）。 */
export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** 目录指纹：文件按相对路径排序，依次哈希「相对路径 \0 长度 \0 内容 \0」。 */
export async function directoryFingerprint(dir: string): Promise<{ sha256: string; sizeBytes: number }> {
  const files: string[] = []
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 32) return
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) await walk(path, depth + 1)
      else if (entry.isFile()) files.push(path)
    }
  }
  await walk(dir, 0)
  files.sort((a, b) => relative(dir, a).split(sep).join('/').localeCompare(relative(dir, b).split(sep).join('/')))
  const hash = createHash('sha256')
  let sizeBytes = 0
  for (const file of files) {
    const rel = relative(dir, file).split(sep).join('/')
    const info = await stat(file)
    sizeBytes += info.size
    hash.update(`${rel}\0`)
    const length = Buffer.alloc(8)
    length.writeBigUInt64LE(BigInt(info.size))
    hash.update(length)
    for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk as Buffer)
    hash.update('\0')
  }
  return { sha256: hash.digest('hex'), sizeBytes }
}

/**
 * 校验一个单文件依赖。
 * @param path - 候选文件路径。
 * @param dependency - 依赖声明。
 * @returns 校验结果。
 */
export async function checkFileDependency(path: string, dependency: ModelDependencyCheck): Promise<DependencyCheckResult> {
  let info
  try {
    info = await stat(path)
  } catch {
    return { status: 'missing', reason: 'model_missing' }
  }
  if (!info.isFile()) return { status: 'missing', reason: 'model_missing' }
  const expectedSize = dependency.sizeBytes ?? null
  const expectedSha = normalizeSha(dependency.sha256)
  const sizeOk = expectedSize === null || expectedSize === info.size
  if (!sizeOk) return { status: 'invalid', reason: 'runtime_hash_mismatch' }
  if (expectedSha.length === 64) {
    const actual = await sha256File(path)
    if (actual !== expectedSha) return { status: 'invalid', reason: 'runtime_hash_mismatch' }
  }
  if (expectedSize === null && !expectedSha) return { status: 'present_unverified', reason: 'identity_unverified' }
  return { status: 'satisfied', reason: '' }
}

/** 通用类型目录名：这类目录只要非空不算有效模型。 */
const GENERIC_DIRS = new Set(['checkpoints', 'unet', 'diffusion_models', 'clip', 'text_encoders', 'vae', 'loras', 'controlnet', 'clip_vision', 'upscale_models'])

/**
 * 校验一个目录依赖（文件数、requiredFiles、verificationFiles）。
 * @param dir - 候选目录。
 * @param dependency - 依赖声明。
 * @returns 校验结果。
 */
export async function checkDirectoryDependency(dir: string, dependency: ModelDependencyCheck): Promise<DependencyCheckResult> {
  try {
    if (!(await stat(dir)).isDirectory()) return { status: 'missing', reason: 'model_missing' }
  } catch {
    return { status: 'missing', reason: 'model_missing' }
  }
  const files: string[] = []
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 32) return
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.name === '.msc') continue
      if (entry.isDirectory()) await walk(path, depth + 1)
      else if (entry.isFile() && !/\.(msc|part|tmp)$/.test(entry.name)) files.push(relative(dir, path).split(sep).join('/'))
    }
  }
  await walk(dir, 0)
  const expected = dependency.expectedFileCount ?? null
  if (expected !== null && files.length < expected) return { status: 'invalid', reason: 'model_invalid' }
  const required = (dependency.requiredFiles ?? []).filter((name) => !name.includes('*') && !name.includes('?'))
  for (const name of required) {
    const safe = safeRelativePath(name)
    if (safe === null || !files.includes(safe)) return { status: 'invalid', reason: 'model_invalid' }
  }
  if (!required.length && expected === null) {
    const base = dir.split(/[\\/]/).pop() ?? ''
    if (!files.length || GENERIC_DIRS.has(base)) return { status: 'invalid', reason: 'model_invalid' }
  }
  for (const verification of dependency.verificationFiles ?? []) {
    const safe = safeRelativePath(verification.path)
    if (safe === null) return { status: 'invalid', reason: 'model_invalid' }
    const result = await checkFileDependency(join(dir, safe), {
      modelId: dependency.modelId,
      ...(verification.sizeBytes !== undefined ? { sizeBytes: verification.sizeBytes } : {}),
      ...(verification.sha256 !== undefined ? { sha256: verification.sha256 } : {}),
    })
    if (result.status !== 'satisfied') return { status: 'invalid', reason: 'runtime_hash_mismatch' }
  }
  return { status: 'satisfied', reason: '' }
}

/** ComfyUI 模型类型到标准子目录的映射（与参考实现一致）。 */
const COMFY_TYPE_DIRS: Readonly<Record<string, string>> = {
  checkpoint: 'checkpoints',
  checkpoints: 'checkpoints',
  lora: 'loras',
  loras: 'loras',
  vae: 'vae',
  controlnet: 'controlnet',
  control_net: 'controlnet',
  clip: 'clip',
  unet: 'unet',
  upscale: 'upscale_models',
}

/**
 * 解析模型目标目录。
 * @param runtimeRoot - 运行时根目录（如 ComfyUI 的 models 根）。
 * @param modelType - 模型类型。
 * @returns 目标目录。
 */
export function resolveTargetDir(runtimeRoot: string, modelType: string): string {
  const sub = COMFY_TYPE_DIRS[modelType.trim().toLowerCase()] ?? ''
  return sub ? join(runtimeRoot, sub) : join(runtimeRoot, 'models')
}
