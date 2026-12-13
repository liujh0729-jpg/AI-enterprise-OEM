/**
 * 本插件共享的原子 JSON 读写：设置与台账的统一落盘方式。
 * 临时文件加改名，读者永远看不到半截 JSON；权限仅当前用户可读写。
 * @module @aipdd/dsh-awbotdsh-intelligent-work/shared/json-store
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 读取并解析一个 JSON 文件；缺失或损坏时返回 null，由调用方决定默认值。 */
export async function readJsonFile(file: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

/**
 * 原子写入：`serialize` 的产物先落临时文件，再改名替换目标。
 * 目标存在但不可 rename 覆盖（Windows 占用）时删除后重试一次。
 */
export async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  try {
    await rename(temp, file)
  } catch {
    await rm(file, { force: true })
    await rename(temp, file)
  }
}
