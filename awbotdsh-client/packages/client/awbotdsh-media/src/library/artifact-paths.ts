/**
 * 产物路径沙箱：只允许项目目录内的相对存储键。
 *
 * 规则（见 docs/ARCHITECTURE.md §9）：
 * - 存储键必须是相对路径，不得以分隔符或盘符开头；
 * - 拼接后必须落在 `realpath` 解析后的产物根目录内；
 * - 读取已落盘文件时再取一次 `realpath`，拒绝符号链接与目录逃逸。
 */

import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, normalize, relative, resolve, sep } from 'node:path'
import { errorCodeOf, libraryError } from './errors.ts'

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

/** 校验单段文件名 / 标识，拒绝空值、路径分隔符与 `..`。 */
export function assertSafeSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT.test(value) || value.includes('..')) {
    throw libraryError('VALIDATION_FAILED', `${label} 不是安全的文件名：${value}`)
  }
  return value
}

/** `candidate` 是否严格位于 `rootReal` 之内（根目录本身不算）。 */
export function insideRoot(rootReal: string, candidate: string): boolean {
  const rel = relative(rootReal, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** 把项目内相对存储键解析为绝对路径；越界或绝对路径直接拒绝。 */
export function resolveStoredPath(rootReal: string, key: string): string {
  if (key === '' || isAbsolute(key) || /^[A-Za-z]:/.test(key)) {
    throw libraryError('VALIDATION_FAILED', `产物存储键必须是项目内相对路径：${key}`)
  }
  const normalized = normalize(key)
  if (normalized === '..' || normalized.startsWith(`..${sep}`)) {
    throw libraryError('VALIDATION_FAILED', `产物存储键越界：${key}`)
  }
  const absolute = resolve(rootReal, normalized)
  if (!insideRoot(rootReal, absolute)) {
    throw libraryError('VALIDATION_FAILED', `产物存储键越界：${key}`)
  }
  return absolute
}

/**
 * 解析一个已落盘文件：必须存在、是普通文件、`realpath` 后仍在产物根目录内。
 *
 * 符号链接即使指向根目录内部也拒绝——产物只由存储层以独占方式创建，出现链接说明目录被外部改动。
 */
export async function resolveExistingFile(rootReal: string, key: string): Promise<string> {
  const absolute = resolveStoredPath(rootReal, key)
  let info
  try {
    info = await lstat(absolute)
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT') throw libraryError('NOT_FOUND', `产物文件不存在：${key}`)
    throw error
  }
  if (info.isSymbolicLink()) throw libraryError('VALIDATION_FAILED', `产物文件不允许是符号链接：${key}`)
  if (!info.isFile()) throw libraryError('VALIDATION_FAILED', `产物路径不是普通文件：${key}`)
  const real = await realpath(absolute)
  if (!insideRoot(rootReal, real)) {
    throw libraryError('VALIDATION_FAILED', `产物路径越界（realpath 在项目目录之外）：${key}`)
  }
  return real
}
