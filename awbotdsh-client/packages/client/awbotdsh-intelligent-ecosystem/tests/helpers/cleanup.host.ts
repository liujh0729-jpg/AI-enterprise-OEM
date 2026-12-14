/**
 * 临时目录清理：spec 并发执行，Windows 上刚关闭的文件句柄会短暂占用目录，
 * 直接 `rm` 可能抛 EPERM/EBUSY，因此先重试再放弃。
 */
import { rm } from 'node:fs/promises'

const RETRIES = 6
const RETRY_DELAY_MS = 50

async function remove(path: string, tolerant: boolean): Promise<void> {
  let lastError: unknown
  for (let attempt = 0; attempt < RETRIES; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 0 })
      return
    } catch (error) {
      // 句柄占用是清理阶段唯一预期的失败：等一个调度周期再试。
      lastError = error
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS))
    }
  }
  if (!tolerant) throw lastError
}

/**
 * 删除目录树，失败时向调用方抛出最后一次错误。
 * @param {string} path 要删除的目录。
 * @returns {Promise<void>}
 */
export function removeTree(path: string): Promise<void> {
  return remove(path, false)
}

/**
 * 删除目录树，重试后仍失败则静默放弃（用于已无法影响断言的收尾清理）。
 * @param {string} path 要删除的目录。
 * @returns {Promise<void>}
 */
export function removeTreeTolerant(path: string): Promise<void> {
  return remove(path, true)
}
