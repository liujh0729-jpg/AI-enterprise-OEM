/**
 * 本插件共享的原子 JSON 读写：复用宿主 `dsh-atomic-write`，不再各自实现临时文件与改名。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/shared/json-store
 */
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

/** 读取并解析一个 JSON 文件；缺失或损坏时返回 null，由调用方决定默认值。 */
export async function readJsonFile(file: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

/** 只有“文件不存在”或“内容不是 JSON”可以按空库初始化；权限、占用等读失败必须上抛。 */
export function isMissingOrInvalidJson (error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError
}

/** 原子写入：宿主轮子负责临时文件、Windows 占用重试与权限收窄。 */
export async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
}
